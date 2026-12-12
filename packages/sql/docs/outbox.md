# Transactional outbox

`@softistx/sql/outbox` writes a message in the same transaction as the change it announces, then a relay forwards it. Nothing is sent for a rolled-back change, and nothing is lost for a committed one: delivery is at least once, so the receiver deduplicates on the row id.

```ts
import { createOutboxRelay, enqueue, pgListener } from '@softistx/sql/outbox';
import { redisQueuePort } from '@softistx/sql/outbox-redis';

declare const mailQueue: { add(data: unknown, opts: { id: string }): Promise<unknown> };

// 1. Export `outbox` from the schema module, so migrations create it:
//    export { outbox } from '@softistx/sql/outbox';

// 2. Write beside the change, in one transaction.
await db.transaction(async (tx) => {
	await tx.insert(orders).values({ organisationId, customerId: id, number: 'A-1' });
	await enqueue(tx, { topic: 'mails', payload: { to: 'ada@example.com' }, key: 'order-1' });
});

// 3. Run a relay (one or several processes: rows are claimed with FOR UPDATE SKIP LOCKED).
const relay = createOutboxRelay({
	db,
	port: redisQueuePort({ queues: { mails: mailQueue } }),
	listener: pgListener(process.env['DATABASE_URL'] ?? ''),
});
await relay.start();
// on shutdown
await relay.stop();
```

- `enqueue(tx, message, { channel? })` inserts a row and calls `pg_notify`, which PostgreSQL delivers on commit only. The payload is stored as JSON, a string included, and reaches the port as the same value. The returned id is the idempotency key: `redisQueuePort` passes it as the job id.
- The relay wakes on NOTIFY (`listener`, its own connection) and polls every `pollIntervalMs` (5 s) as a fallback; the poll also picks up retries that became due. Without `listener` it only polls.
- Each cycle claims up to `batchSize` due rows, calls `port.send(record)` and marks the row sent in the same transaction. A throw schedules a retry after `min(maxMs, baseMs * 2^(attempts-1))`; after `maxAttempts` the row is parked (`failed_at`, `last_error`) and never claimed again. Order is by creation, but a retry can be overtaken by a later row.
- `stop()` stops waking, waits for the batch in progress (the drain does not claim another) and closes the LISTEN connection. `start()` marks the relay running only once the listener has subscribed; a failed `start()` leaves it stopped and can be retried, and a `stop()` during `start()` unsubscribes. `flush()` drains what is due, for tests or a shutdown hook.
- `@softistx/sql/outbox-redis` holds `redisQueuePort`, its own subpath (it left `@softistx/sql/outbox`). `@softistx/redis` (`>=0.24.2 <1`) is an optional peer: neither the core, the relay nor the adapter imports it at run time. The adapter types a queue structurally (`QueueLike`: `add(data, { id })`), and a type spec checks that a queue from `@softistx/redis`'s `bindQueue` fits. A topic without a queue fails and retries: [troubleshooting](troubleshooting.md#no-queue-is-registered-for-topic).
- Channels are per `enqueue`/relay (`channel` option, default `softistx_outbox`): use a distinct one per environment sharing a database.

## Purging sent rows

The relay deletes sent rows (`sent_at`) older than `purgeAfterMs`, 7 days by default; `purgeAfterMs: false` keeps them. Parked rows (`failed_at`) and rows not yet sent are never purged.

```ts
import { createOutboxRelay } from '@softistx/sql/outbox';

declare const port: { send(record: { id: string; topic: string; payload: unknown }): Promise<void> };
createOutboxRelay({ db, port, purgeAfterMs: 24 * 3_600_000 }); // keep one day
createOutboxRelay({ db, port, purgeAfterMs: false }); // keep everything
```

- The purge runs on the relay's own loop, after a drain, at most once per `purgeIntervalMs` (1 hour), and stops with `stop()`. A failure goes to `onError`; it never stops the relay.
- Rows go in batches of `purgeBatchSize` (1000) per statement, skipping rows another process holds, so one delete never locks the table.
- `relay.purge()` runs it now and returns the rows deleted (0 when disabled).
- The `outbox` table carries a partial index on `(created_at, id)` for the relay's claim (`where sent_at is null and failed_at is null`), and a partial index on `sent_at` (`where sent_at is not null`) for it: `migrate:generate` adds it with the table.
