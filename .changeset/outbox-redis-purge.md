---
'@softistx/sql': minor
---

Move `redisQueuePort` (and `QueueLike`, `RedisQueuePortOptions`) from `@softistx/sql/outbox` to its own subpath `@softistx/sql/outbox-redis`. **Breaking, pre-1.0:** import it from the new subpath. It still imports nothing from Redis at run time; a type spec checks that a `@softistx/redis` queue fits `QueueLike`, and the optional peer range is now `>=0.24.2 <1`.

The relay purges sent records older than 7 days by default: new options `purgeAfterMs` (`false` keeps them), `purgeIntervalMs` and `purgeBatchSize`, a `relay.purge()` method, batched deletes on the relay's loop. The `outbox` table gains a partial index on `sent_at`; generate a migration for it.
