# @softistx/sql

## 1.1.1

### Patch Changes

- [#71](https://github.com/softistx/sql/pull/71) [`b290427`](https://github.com/softistx/sql/commit/b290427b19ba18afb550917a427ec9440a77c6ae) Thanks [@SteveGT96](https://github.com/SteveGT96)! - The published types now resolve under `moduleResolution: NodeNext`: relative imports in the declarations carry their `.js` extension, so a consumer no longer gets `TS2834`, nor loses names to `any`, with `skipLibCheck` off or on. The package no longer ships declaration maps (`.d.ts.map`).

## 1.1.0

### Minor Changes

- [#67](https://github.com/softistx/sql/pull/67) [`12bf3f9`](https://github.com/softistx/sql/commit/12bf3f928fc13f5cc2e8d78369b8273c094cfb11) Thanks [@SteveGT96](https://github.com/SteveGT96)! - Table aliases in the query builder: `alias(table, 'buyer')` returns a typed reference for `from` and `join`, so a table can be joined twice or joined to itself. Its columns work in `where`, `select`, `groupBy` and `orderBy`, a left-joined alias is typed `| null` on its own, and rows are keyed by the alias name. Aliases are read-only: `insert`, `update`, `delete`, `find`, `loader`, `repository` and `relations` refuse them. A select now also refuses two references with the same name, which PostgreSQL already rejected.

## 1.0.1

### Patch Changes

- [#60](https://github.com/softistx/sql/pull/60) [`69cf840`](https://github.com/softistx/sql/commit/69cf840418718a93906c637fbfb927fcef028933) Thanks [@SteveGT96](https://github.com/SteveGT96)! - A repository `update` or `softDelete` on a table without a tenant now runs as one statement, with no transaction around it, so an update with an expected version costs about the same as raw SQL.

## 1.0.0

### Major Changes

- [#43](https://github.com/softistx/sql/pull/43) [`60f339c`](https://github.com/softistx/sql/commit/60f339cb2e66322f205e278a4a36aca55ec34120) Thanks [@SteveGT96](https://github.com/SteveGT96)! - 1.0.0. A Bun-native, type-safe ORM for PostgreSQL, built on `Bun.SQL`, with no code generation.
  
  - **Schema in TypeScript.** Tables, columns, indexes, foreign keys, enums, typed JSONB and full-text vectors, with `Row`, `Insert` and `Update` types and Zod schemas derived from them.
  - **A typed query builder and raw SQL.** SQL-shaped selects, joins, aggregates, upserts, CTEs, JSON path operators and ranked search, plus a parameterised `db.sql` template.
  - **Relations in one statement.** `one`, `many` and many-to-many, `with` to any depth, a batch loader for resolvers.
  - **Repositories.** Tenant scope, soft delete with cascade, actor stamps, optimistic versions and cursor pagination.
  - **Multi-tenant by default.** Row-level security policies generated from the schema, `db.transaction(fn, { tenant })`, `db.scoped(tenant)` and a `tenant-not-set` error. One transaction serves one tenant: `tx.scoped(t)` and scoped repository calls set it once and keep it, and another tenant on the same `Tx` throws `UsageError` with the code `tenant-mismatch`.
  - **Connection and errors.** A pool, transactions with savepoints, isolation and bounded retries, and one error family with stable codes (`isSqlError`).
  - **Migrations you review.** Generated SQL diffs with rename detection (a detected rename is marked `-- REVIEW: detected rename`, and a table rename also renames the names derived from the table, keeping names you chose), a committed snapshot, a checksummed runner under an advisory lock that refuses two files with one id (`duplicate-id`), TypeScript data migrations.
  - **JSON stored as itself.** A jsonb value is stored as the JSON it is (strings, numbers, booleans and JSON-looking strings included); a bigint inside one throws a `UsageError`.
  - **A transactional outbox** with a LISTEN/NOTIFY relay, retries, parking and purge, and a Redis queue adapter.
  - **Tests on a real database.** One ephemeral database per spec file, cloned from a template.
  - **Telemetry.** Spans and a slow query log.
  
  Subpaths: `@softistx/sql`, `@softistx/sql/migrate`, `@softistx/sql/outbox`, `@softistx/sql/outbox-redis` (`@softistx/redis` optional peer), `@softistx/sql/testing` and `@softistx/sql/telemetry` (`@softistx/telemetry` optional peer). The migrations CLI is the `softistx-sql` binary (`softistx-sql migrate:generate`, `migrate:check`, `migrate:run`). Guides, a troubleshooting page and a Claude Code plugin ship with it.
