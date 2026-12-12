import { describe, expect, test } from 'bun:test';
import { createTestDatabases } from '../testing';
import {
	createOutboxRelay,
	enqueue,
	type OutboxPort,
	type OutboxRecord,
	outbox,
	pgListener,
	redisQueuePort,
} from './index';

const dbs = await createTestDatabases({ schema: { outbox } });

let channelCounter = 0;
const uniqueChannel = () => `ob_ch_${Date.now()}_${++channelCounter}`;

function fakePort(fail: (r: OutboxRecord) => boolean = () => false) {
	const sent: OutboxRecord[] = [];
	const port: OutboxPort = {
		async send(record) {
			if (fail(record)) throw new Error('boom');
			sent.push(record);
		},
	};
	return { port, sent };
}

async function until(check: () => boolean, ms = 3000): Promise<void> {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out');
		await Bun.sleep(10);
	}
}

describe.skipIf(!dbs.available)('outbox', () => {
	const t = dbs.useTestDb();
	const rows = () =>
		t.db.query<{
			id: string;
			sentAt: Date | null;
			failedAt: Date | null;
			attempts: number;
			lastError: string | null;
			payload: unknown;
		}>(
			'select id, sent_at as "sentAt", failed_at as "failedAt", attempts, last_error as "lastError", payload from outbox order by created_at, id',
		);
	const reset = () => t.db.query('delete from outbox');

	test('enqueue writes with the change and rolls back with it', async () => {
		await reset();
		await expect(
			t.db.transaction(async (tx) => {
				await enqueue(tx, { topic: 'a', payload: { n: 1 } });
				throw new Error('abort');
			}),
		).rejects.toThrow('abort');
		expect(await rows()).toHaveLength(0);

		const id = await t.db.transaction((tx) =>
			enqueue(tx, { topic: 'a', payload: { n: 2 }, key: 'k' }),
		);
		const [row] = await rows();
		expect(row?.id).toBe(id);
		expect(row?.sentAt).toBeNull();
	});

	test('flush forwards once, with the row id, and marks sent', async () => {
		await reset();
		const id = await t.db.transaction((tx) =>
			enqueue(tx, { topic: 'a', payload: { n: 3 }, key: 'k' }),
		);
		const { port, sent } = fakePort();
		const relay = createOutboxRelay({ db: t.db, port });
		expect(await relay.flush()).toBe(1);
		expect(await relay.flush()).toBe(0);
		expect(sent).toEqual([
			{ id, topic: 'a', key: 'k', payload: { n: 3 }, attempts: 0 },
		]);
		expect((await rows())[0]?.sentAt).not.toBeNull();
	});

	test('claims in batches and never twice across concurrent relays', async () => {
		await reset();
		await t.db.transaction(async (tx) => {
			for (let i = 0; i < 25; i++)
				await enqueue(tx, { topic: 'a', payload: { i } });
		});
		const a = fakePort();
		const b = fakePort();
		const [x, y] = await Promise.all([
			createOutboxRelay({ db: t.db, port: a.port, batchSize: 5 }).flush(),
			createOutboxRelay({ db: t.db, port: b.port, batchSize: 5 }).flush(),
		]);
		expect(x + y).toBe(25);
		const ids = [...a.sent, ...b.sent].map((r) => r.id);
		expect(new Set(ids).size).toBe(25);
	});

	test('a failure backs off, then succeeds', async () => {
		await reset();
		await t.db.transaction((tx) => enqueue(tx, { topic: 'a', payload: 1 }));
		let calls = 0;
		const { port, sent } = fakePort(() => ++calls === 1);
		const errors: unknown[] = [];
		const relay = createOutboxRelay({
			db: t.db,
			port,
			backoff: { baseMs: 60, maxMs: 60 },
			onError: (e) => errors.push(e),
		});
		expect(await relay.flush()).toBe(0);
		const [failed] = await rows();
		expect(failed?.attempts).toBe(1);
		expect(failed?.lastError).toBe('boom');
		expect(errors).toHaveLength(1);
		expect(await relay.flush()).toBe(0); // not due yet
		await Bun.sleep(120);
		expect(await relay.flush()).toBe(1);
		expect(sent[0]?.attempts).toBe(1);
	});

	test('a row is parked after maxAttempts', async () => {
		await reset();
		await t.db.transaction((tx) => enqueue(tx, { topic: 'a', payload: 1 }));
		const { port } = fakePort(() => true);
		const relay = createOutboxRelay({
			db: t.db,
			port,
			maxAttempts: 2,
			backoff: { baseMs: 1, maxMs: 1 },
		});
		await relay.flush();
		await Bun.sleep(10);
		await relay.flush();
		const [row] = await rows();
		expect(row?.failedAt).not.toBeNull();
		expect(row?.attempts).toBe(2);
		await Bun.sleep(10);
		expect(await relay.flush()).toBe(0);
	});

	test('NOTIFY wakes the relay long before the poll', async () => {
		await reset();
		const channel = uniqueChannel();
		const { port, sent } = fakePort();
		const relay = createOutboxRelay({
			db: t.db,
			port,
			channel,
			listener: pgListener(t.url),
			pollIntervalMs: 60_000,
		});
		await relay.start();
		await t.db.transaction((tx) =>
			enqueue(tx, { topic: 'a', payload: { w: 1 } }, { channel }),
		);
		await until(() => sent.length === 1);
		await relay.stop();
	});

	test('polling alone picks rows up when nothing notifies', async () => {
		await reset();
		const { port, sent } = fakePort();
		const relay = createOutboxRelay({
			db: t.db,
			port,
			channel: uniqueChannel(),
			pollIntervalMs: 40,
		});
		await relay.start();
		await t.db.transaction((tx) => enqueue(tx, { topic: 'a', payload: 1 }));
		await until(() => sent.length === 1);
		await relay.stop();
	});

	test('stop waits for the cycle and nothing is sent afterwards', async () => {
		await reset();
		const { port, sent } = fakePort();
		const relay = createOutboxRelay({
			db: t.db,
			port,
			channel: uniqueChannel(),
			pollIntervalMs: 20,
		});
		await relay.start();
		await relay.stop();
		await t.db.transaction((tx) => enqueue(tx, { topic: 'a', payload: 1 }));
		await Bun.sleep(100);
		expect(sent).toHaveLength(0);
	});

	test('the Redis adapter adds to the topic queue with the row id as job id', async () => {
		await reset();
		const added: Array<{ data: unknown; id: string }> = [];
		const port = redisQueuePort({
			queues: {
				mails: {
					async add(data, options) {
						added.push({ data, id: options.id });
					},
				},
			},
		});
		const id = await t.db.transaction((tx) =>
			enqueue(tx, { topic: 'mails', payload: { to: 'x' } }),
		);
		await t.db.transaction((tx) => enqueue(tx, { topic: 'nope', payload: 1 }));
		await createOutboxRelay({ db: t.db, port }).flush();
		expect(added).toEqual([{ data: { to: 'x' }, id }]);
		const unrouted = (await rows()).find((r) => r.lastError !== null);
		expect(unrouted?.lastError).toContain('nope');
	});
});
