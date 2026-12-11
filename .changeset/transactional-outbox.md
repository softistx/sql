---
'@softistx/sql': minor
---

Add `@softistx/sql/outbox`: an `outbox` table for the schema DSL, `enqueue(tx, { topic, payload, key })` writing in the caller's transaction with a `pg_notify`, and `createOutboxRelay` that wakes on LISTEN/NOTIFY (`pgListener`) or a fallback poll, claims rows with `FOR UPDATE SKIP LOCKED`, forwards them through an `OutboxPort` with the row id as idempotency key, retries with backoff, parks a row after `maxAttempts` and stops cleanly. `redisQueuePort` adapts `@softistx/redis` queues (optional peer).
