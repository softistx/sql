import { afterAll, describe, expect, test } from 'bun:test';
import {
	createTelemetry,
	memoryExporter,
	span,
	withTelemetry,
} from '@softistx/telemetry';
import { createDb } from '../connection';
import { requireDatabase, testUrl } from '../connection/test-database';
import { telemetryInstrument } from './index';

function need<T>(value: T | undefined): T {
	if (value === undefined) throw new Error('missing');
	return value;
}

const available = await requireDatabase('telemetry specs');

describe.skipIf(!available)('telemetry (PostgreSQL)', () => {
	const slow: { text: string; durationMs: number; error?: unknown }[] = [];
	const instrumented = (opts: Parameters<typeof telemetryInstrument>[0] = {}) =>
		createDb({ url: testUrl, max: 2, instrument: telemetryInstrument(opts) });
	const dbs = [instrumented()];
	const primary = () => need(dbs[0]);
	afterAll(async () => {
		for (const d of dbs) await d.close();
	});

	async function capture(fn: () => Promise<unknown>) {
		const memory = memoryExporter();
		const telemetry = createTelemetry('tl_spec', { exporters: [memory] });
		await withTelemetry(telemetry, async () => {
			await fn().catch(() => undefined);
		});
		await telemetry.flush();
		return memory.spans;
	}

	test('a query is one span with statement and row count, no parameters', async () => {
		const db = primary();
		const spans = await capture(() =>
			db.query('select $1::text as v', ['s3cret-value']),
		);
		expect(spans).toHaveLength(1);
		const s = need(spans[0]);
		expect(s.attributes['db.system']).toBe('postgresql');
		expect(s.attributes['db.query.text']).toBe('select $1::text as v');
		expect(s.attributes['db.response.returned_rows']).toBe(1);
		expect(s.attributes['db.query.parameters']).toBeUndefined();
		expect(JSON.stringify(s)).not.toContain('s3cret-value');
	});

	test('parameters are opt-in', async () => {
		const db = instrumented({ includeParameters: true });
		dbs.push(db);
		const spans = await capture(() =>
			db.query('select $1::text as v', ['s3cret-value']),
		);
		expect(spans[0]?.attributes['db.query.parameters']).toEqual([
			's3cret-value',
		]);
	});

	test('a transaction span parents its queries and savepoints', async () => {
		const db = primary();
		const spans = await capture(() =>
			db.transaction(
				async (tx) => {
					await tx.query('select 1 as a');
					await tx.transaction((inner) => inner.query('select 2 as b'));
				},
				{ isolation: 'serializable' },
			),
		);
		const tx = need(spans.find((s) => s.name === 'transaction'));
		const sp = need(spans.find((s) => s.name === 'savepoint'));
		expect(tx.attributes['db.transaction.isolation']).toBe('serializable');
		expect(tx.attributes['db.transaction.attempt']).toBe(1);
		const selects = spans.filter((s) => s.name === 'select');
		expect(selects).toHaveLength(2);
		expect(selects[0]?.parent).toBe(tx.context.spanId);
		expect(selects[1]?.parent).toBe(sp.context.spanId);
		expect(sp.parent).toBe(tx.context.spanId);
	});

	test('a failure carries the SQLSTATE and the span errors', async () => {
		const db = primary();
		const spans = await capture(() => db.query('select 1/0'));
		const s = need(spans[0]);
		expect(s.attributes['db.response.status_code']).toBe('22012');
		expect(s.status).toBe('error');
	});

	test('the query span nests under the caller span', async () => {
		const db = primary();
		const spans = await capture(() =>
			span('handler', {}, () => db.query('select 1')),
		);
		const parent = need(spans.find((s) => s.name === 'handler'));
		expect(spans.find((s) => s.name === 'select')?.parent).toBe(
			parent.context.spanId,
		);
	});

	test('slow queries above the threshold are logged, fast ones are not', async () => {
		const db = instrumented({
			slowQuery: {
				thresholdMs: 50,
				log: (s) => void slow.push(s),
			},
		});
		dbs.push(db);
		await db.query('select 1 as fast');
		expect(slow).toHaveLength(0);
		await db.query('select pg_sleep(0.1)');
		expect(slow).toHaveLength(1);
		expect(slow[0]?.text).toBe('select pg_sleep(0.1)');
		expect(slow[0]?.durationMs).toBeGreaterThanOrEqual(50);
		expect(slow[0]).not.toHaveProperty('params');
	});
});
