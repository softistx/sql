---
name: use-sql
description: >-
  Wire and use @softistx/sql in an application: the schema in TypeScript, the
  query builder, repositories, migrations and tenant row-level security. This
  is the index: the package ships the detail. Use when an app depends on
  @softistx/sql, or when an error mentions it.
---

# Skill: Use @softistx/sql

This skill is the index. The detail lives in what the package ships, and **the
installed copy is the one that matches the app's version**. Read it there,
never from memory.

```
node_modules/@softistx/sql/README.md                    API and Traps: read before writing code
node_modules/@softistx/sql/docs/README.md               every guide, and when to read it
node_modules/@softistx/sql/docs/roadmap.md              what is shipped and what is coming
```

`references/packages.md` (generated) lists every package with its entry
points, peers and the docs it ships.

## Which guide

| You are | Read |
| --- | --- |
| declaring tables, indexes, JSONB or search vectors | `docs/schema.md` |
| opening the db, a transaction, handling an error | `docs/connection.md` |
| writing a select, a self-join (`alias`), an upsert, a CTE or raw SQL | `docs/query.md` |
| loading a tree, a batch loader, `db.scoped(tenant)` | `docs/relations.md` |
| tenant scope, soft delete, versions, pagination | `docs/repositories.md` |
| changing the schema, running migrations | `docs/migrations.md` |
| sending a message with a change | `docs/outbox.md` |
| writing specs on a real database | `docs/testing.md` |
| an error or message you do not understand | `docs/troubleshooting.md` |

## Subpaths

`@softistx/sql` (schema, `createDb`, builder, relations, repositories, errors),
`/migrate`, `/outbox`, `/outbox-redis`, `/testing`, `/telemetry`.

## House rules the docs argue for

- A table is named by the key it is exported under from the schema module, and
  `createDb({ url, schema })` is given that module: no table name is repeated.
- Reads and writes go through the db (`db.select`, `db.find`, `db.repository`),
  never through free builders; there is no `.run()`.
- A tenant table is reached only through `db.transaction(fn, { tenant })`,
  `db.scoped(tenant)` or a scoped repository; the application role is never a
  superuser or `BYPASSRLS`. One transaction serves one tenant: a scoped call for
  another tenant on the same `Tx` throws `tenant-mismatch`.
- A migration that was applied is never edited. Generate a new one.
- A change to the schema is `softistx-sql migrate:generate`, reviewed, then committed
  with its `snapshot.json`.
