# Roadmap

The same plan is kept at the repository root. What a consumer of `@softistx/sql` gets, in order. No dates.

## Now

- A go or no-go on type inference: a schema declared in TypeScript yields precise read and write types, and the compiler stays fast on a large schema.
- A workspace that builds, tests and publishes `@softistx/sql` to npm from a tag.
- A schema DSL: tables, columns, indexes, foreign keys and row-level security declared in TypeScript, with inferred types and derived Zod schemas, and no code generation.
- A typed, SQL-shaped query builder, and typed raw SQL that refers to the schema.
- A connection on `Bun.SQL` with transactions, savepoints and typed errors.
- Migrations as generated, reviewed SQL files that only grow, applied under an advisory lock.
- Repositories with tenant scope, soft delete, actors, optimistic versions and cursor pagination.
- Relations loaded in one statement and returned as a typed tree.
- A test harness that gives each test file its own ephemeral database.
- Typed JSONB columns with path operators, and full-text search over generated `tsvector` columns with `unaccent`, language dictionaries, a GIN index and ranked `search()`.

## Next

- A transactional outbox and LISTEN/NOTIFY: see the [outbox guide](outbox.md).

## Later

- A 1.0 with complete docs, guides and troubleshooting, and telemetry spans around every statement.

## Not planned

- MySQL or SQLite support: PostgreSQL only.
- Lazy loading of relations.
- Automatic schema sync in production: migrations are reviewed SQL.

## Shipped

Nothing yet.
