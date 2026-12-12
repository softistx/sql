# @softistx/sql: documentation

Start with the [package README](../README.md) for the quick start. Every snippet in these guides is type-checked against the package by `bun run check:docs`.

- [Schema](schema.md): tables, columns, indexes, inferred types and derived Zod.
- [Connection](connection.md): `createDb`, transactions, errors, telemetry.
- [Queries](query.md): the builder, raw SQL, upserts, CTEs, JSON and full-text search, row validation.
- [Relations](relations.md): `relations`, nested `with` in one statement, the batch loader, scoped reads.
- [Repositories](repositories.md): tenant scope with RLS, soft delete, actors, versions, cursor pagination.
- [Migrations](migrations.md): generated SQL diffs, snapshot, locked runner, data migrations.
- [Outbox](outbox.md): transactional outbox, LISTEN/NOTIFY relay, Redis queue adapter.
- [Testing](testing.md): ephemeral databases per spec file, cloned from a template.
- [Troubleshooting](troubleshooting.md): every error and trap, by message.
- [Roadmap](roadmap.md): what is shipped and what comes next.
