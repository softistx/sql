# @softistx/sql: documentation

In design. The plan is in the [roadmap](roadmap.md).

- [Schema guide](schema.md): tables, columns, indexes, inferred types and derived Zod.
- [Migrations](migrations.md): generated SQL diffs, snapshot, locked runner, data migrations.
- [Query guide](query.md): the builder, raw SQL, upserts, CTEs and row validation.
- [Testing](testing.md): ephemeral databases per spec file, cloned from a template.
- [Relations](relations.md): `relations`, nested `with` in one statement, the batch loader.
- [Repositories](repositories.md): tenant scope with RLS, soft delete, actors, versions, cursor pagination.
- [Outbox](outbox.md): transactional outbox, LISTEN/NOTIFY relay, Redis queue adapter.
