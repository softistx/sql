# @softistx/sql

A Bun-native ORM for PostgreSQL, built on `Bun.SQL`. It is type-safe out of the box, with no code generation step.

> Status: in design. The first slice is a timed type-inference spike. See [docs/roadmap.md](docs/roadmap.md) once it lands.

## Goals

- **Schema in TypeScript.** Tables, columns, indexes, foreign keys and row-level security are declared in code. Read and write types are inferred from that declaration, and Zod schemas are derived from it. Nothing is generated.
- **Three layers:**
  - a typed, SQL-shaped query builder;
  - repositories, with tenant scope, soft delete, actors, optimistic versions and cursor pagination;
  - typed raw SQL with schema references, as an escape hatch.
- **Relations in one query.** Nested relations load in a single statement, returned as a typed tree. A per-request batch loader is included.
- **Migrations you review.** Generated SQL diffs are committed and append-only, and the runner applies them under an advisory lock.
- **Multi-tenant by default.** A tenant column is enforced both by PostgreSQL row-level security and by a scope in the code.
- **Batteries:**
  - transactions and savepoints;
  - typed JSONB columns;
  - full-text search;
  - a transactional outbox and LISTEN/NOTIFY;
  - an ephemeral database per test file;
  - telemetry spans.

PostgreSQL only. Bun only.

## Development

```sh
bun install
bun run lint
bun run typecheck   # bun check
bun run build
bun run test
```

See [AGENTS.md](AGENTS.md) for the design decisions and house rules.

## License

MIT
