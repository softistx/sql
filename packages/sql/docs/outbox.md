# Transactional outbox

> The guides are being rewritten for the db-first API (`db.select`, `db.find`, tables named by their schema export; #13). Where an example here still shows `.run(executor)`, a table name argument or `relational`, read the README.

`@softistx/sql/outbox` writes a message in the same transaction as the change it announces, then a relay forwards it. Nothing is sent for a rolled-back change, and nothing is lost for a committed one: delivery is at least once, so the receiver deduplicates on the row id.

```ts
import { createOutboxRelay, enqueue, outbox, pgListener, redisQueuePort } from '@softistx/sql/outbox';

// 1. Put `outbox` in your schema so migrations create it.
export const schema = [orders, outbox];

// 2. Write beside the change, in one transaction.
await db.transaction(async (tx) => {
	await tx.query('insert into orders ...');
	await enqueue(tx, { topic: 'mails', payload: { to: 'ada@example.com' }, key: 'order-1' });
});

// 3. Run a relay (one or several processes: rows are claimed with FOR UPDATE SKIP LOCKED).
const relay = createOutboxRelay({
	db,
	port: redisQueuePort({ queues: { mails: redis.queues.mails } }),
	listener: pgListener(process.env.DATABASE_URL!),
});
await relay.start();
// on shutdown
await relay.stop();
```

- `enqueue(tx, message, { channel? })` inserts a row and calls `pg_notify`, which PostgreSQL delivers on commit only. The returned id is the idempotency key: `redisQueuePort` passes it as the job id.
- The relay wakes on NOTIFY (`listener`, its own connection) and polls every `pollIntervalMs` (5 s) as a fallback; the poll also picks up retries that became due. Without `listener` it only polls.
- Each cycle claims up to `batchSize` due rows, calls `port.send(record)` and marks the row sent in the same transaction. A throw schedules a retry after `min(maxMs, baseMs * 2^(attempts-1))`; after `maxAttempts` the row is parked (`failed_at`, `last_error`) and never claimed again. Order is by creation, but a retry can be overtaken by a later row.
- `stop()` stops waking, waits for the cycle in progress and closes the LISTEN connection. `flush()` drains what is due, for tests or a shutdown hook.
- `@softistx/redis` is an optional peer: the core and the relay import nothing from it. `redisQueuePort` takes any queue with `add(data, { id })`; a topic without a queue fails and retries.
- Channels are per `enqueue`/relay (`channel` option, default `softistx_outbox`): use a distinct one per environment sharing a database.
