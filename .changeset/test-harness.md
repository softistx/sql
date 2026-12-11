---
'@softistx/sql': minor
---

Add `@softistx/sql/testing`: `createTestDatabases` builds a template database once (from migrations or the schema DDL, under an advisory lock, reused while its checksum matches) and `useTestDb()` clones one per spec file and drops it with `WITH (FORCE)`; it skips with a message when PostgreSQL is unreachable. `requireDatabase`, `databaseReachable` and `testUrl` move there. Fixes found by the harness: `createDb` now decodes `bigint` columns to `BigInt` (as the derived `z.bigint()` expects) and the query builder binds `jsonb` values as is instead of double-encoding them as JSON strings.
