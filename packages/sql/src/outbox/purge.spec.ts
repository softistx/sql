import { describe, expect, test } from 'bun:test';
import { createTestDatabases } from '../testing';
import { createOutboxRelay, enqueue, outbox } from './index';

const dbs = await createTestDatabases({ schema: { outbox } });

describe.skipIf(!dbs.available)('outbox purge', () => {
	const t = dbs.useTestDb();
	const port = { async send() {} };
	const ids = () =>
		t.db
			.query<{ id: string }>('select id from outbox order by created_at, id')
			.then((r) => r.map((x) => x.id));

	/** Rows: old sent, recent sent, old unsent, old failed. */
	async function seed() {
		await t.db.query('delete from outbox');
		const make = () =>
			t.db.transaction((tx) => enqueue(tx, { topic: 'a', payload: 1 }));
		const [oldSent, recentSent, unsent, failed] = [
			await make(),
			await make(),
			await make(),
			await make(),
		] as [string, string, string, string];
		await t.db.query(
			`update outbox set sent_at = now() - interval '8 days' where id = $1`,
			[oldSent],
		);
		await t.db.query(
			`update outbox set sent_at = now() - interval '1 day' where id = $1`,
			[recentSent],
		);
		await t.db.query(
			`update outbox set failed_at = now() - interval '9 days' where id = $1`,
			[failed],
		);
		return { oldSent, recentSent, unsent, failed };
	}

	test('deletes only sent rows older than the cutoff (7 days by default)', async () => {
		const s = await seed();
		const relay = createOutboxRelay({ db: t.db, port });
		expect(await relay.purge()).toBe(1);
		expect(new Set(await ids())).toEqual(
			new Set([s.recentSent, s.unsent, s.failed]),
		);
	});

	test('purgeAfterMs sets the cutoff', async () => {
		const s = await seed();
		const relay = createOutboxRelay({
			db: t.db,
			port,
			purgeAfterMs: 12 * 3_600_000,
		});
		expect(await relay.purge()).toBe(2);
		expect(new Set(await ids())).toEqual(new Set([s.unsent, s.failed]));
	});

	test('false keeps every row', async () => {
		await seed();
		const relay = createOutboxRelay({ db: t.db, port, purgeAfterMs: false });
		expect(await relay.purge()).toBe(0);
		await relay.start();
		await Bun.sleep(100);
		await relay.stop();
		expect(await ids()).toHaveLength(4);
	});

	test('purges in bounded batches', async () => {
		await t.db.query('delete from outbox');
		for (let i = 0; i < 7; i++)
			await t.db.transaction((tx) => enqueue(tx, { topic: 'a', payload: i }));
		await t.db.query(`update outbox set sent_at = now() - interval '10 days'`);
		const statements: number[] = [];
		const counting = Object.create(t.db, {
			query: {
				value: async (sql: string, params?: unknown[]) => {
					const rows = await t.db.query<{ id: string }>(sql, params);
					if (sql.includes('delete from')) statements.push(rows.length);
					return rows;
				},
			},
		});
		const relay = createOutboxRelay({ db: counting, port, purgeBatchSize: 3 });
		expect(await relay.purge()).toBe(7);
		expect(statements).toEqual([3, 3, 1]);
		expect(await ids()).toHaveLength(0);
	});

	test('the running relay purges on its loop, at most once per interval', async () => {
		const s = await seed();
		const relay = createOutboxRelay({
			db: t.db,
			port,
			pollIntervalMs: 20,
			purgeIntervalMs: 60_000,
		});
		await relay.start();
		await Bun.sleep(150);
		expect(new Set(await ids())).toEqual(
			new Set([s.recentSent, s.unsent, s.failed]),
		);
		// A second old row is left alone until the interval has passed.
		const id = await t.db.transaction((tx) =>
			enqueue(tx, { topic: 'a', payload: 2 }),
		);
		await t.db.query(
			`update outbox set sent_at = now() - interval '8 days' where id = $1`,
			[id],
		);
		await Bun.sleep(150);
		await relay.stop();
		expect(await ids()).toContain(id);
	});
});
