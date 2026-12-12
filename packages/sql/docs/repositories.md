# Repositories

> The guides are being rewritten for the db-first API (`db.select`, `db.find`, tables named by their schema export; #13). Where an example here still shows `.run(executor)`, a table name argument or `relational`, read the README.

`repository(db, table)` wraps a table with the writes and reads most services repeat: a tenant scope enforced twice (row level security and a predicate in code), soft delete with cascade, actor stamps, an optimistic version and cursor pagination.

```ts
import { repository } from '@softistx/sql';

export const projects = table(
	'projects',
	{ id: uuidPrimaryKey(), organisationId: uuid().notNull(), name: text().notNull() },
	{ tenant: 'organisationId', softDelete: true, actors: true, version: true },
);

const repo = repository(db, projects, { schema: [projects, tasks] });
const mine = repo.scoped(organisationId, userId); // tenant and actor
const row = await mine.insert({ name: 'Launch' });
await mine.update(row.id, { name: 'Launch 2' }, { expectedVersion: row.version });
```

## Table options

| Option | Adds | Effect |
| --- | --- | --- |
| `tenant: 'column'` | nothing (you declare the column) | row level security, and a tenant predicate on every scoped call |
| `softDelete: true` | `deletedAt`, `deletedBy` | `softDelete` and `restore`; deleted rows are hidden |
| `timestamps: true` | `createdAt`, `updatedAt` | not null, default `now()` truncated to the millisecond; `updatedAt` is stamped by every update; off by default |
| `actors: true` | `createdBy`, `updatedBy`, and the `timestamps` columns | implies `timestamps`; the actors are stamped from the scope's actor |
| `version: true` | `version` integer, default 1 | bumped by every update |

The added columns are part of `Row`, `Insert` and `Update`. Declaring one yourself throws.

## Scope

- `repo.scoped(tenantId, actor?)` runs every call in a transaction (a savepoint when the repository was built over a `Tx`: `repository(tx, table)`) that first runs `set_config('app.tenant', id, true)`, and adds `tenant = id` to the query. Inserts fill the tenant column; giving another tenant throws `ScopeError`.
- A repository over a tenant table refuses unscoped calls with `ScopeError`. `repo.unscoped()` is the explicit opt-out (admin jobs, migrations). It still obeys RLS for the connection's role.
- A scope set on a shared transaction stays set for the rest of that transaction.

## Row level security

The migration diff emits, for a `tenant` table, `enable` and `force row level security` and a policy `<table>_tenant` comparing the tenant column with `softistx_sql_tenant()::<type>`. That helper function, created once by the migration, reads `app.tenant` and raises `tenant-not-set` (SQLSTATE `TN001`, `TenantNotSetError`) when it is null or empty (a pooled connection that had a tenant reads back `''`), so a query outside `db.transaction(fn, { tenant })` fails loudly instead of returning no row. A snapshot written before the helper existed gets the function and re-created policies at the next `migrate generate`. Removing the option drops the policy and disables RLS (the drop is written for review). A violation (SQLSTATE 42501) becomes `RowSecurityError` (code `row-security-violation`).

**`tenant-not-set: app.tenant is not set; run the query in db.transaction(fn, { tenant })`.** A query reached a tenant table on a connection where `app.tenant` is null or empty. Run it in `db.transaction(fn, { tenant })` or through a scoped repository, or call `tx.setLocal('app.tenant', id)` first; `isSqlError(error, 'tenant-not-set')` detects it.

**Role requirement.** PostgreSQL skips RLS for superusers, for roles with `BYPASSRLS` and, without `force`, for the table owner. The application must connect as a role that is none of these: create a login role, grant it the table privileges, and run migrations with a different, owning role. The tests of this package connect as a non-superuser `sql_app` for the same reason.

## Methods

`findById`, `findOne(where)`, `find({ where, orderBy, limit })`, `insert`, `insertMany`, `update(id, patch, { expectedVersion })`, `softDelete(id)`, `restore(id)`, `hardDelete(id)`. `where` is an expression or a partial row. Soft-deleted rows are hidden unless `withDeleted: true`.

`update` refuses managed columns (primary key, tenant, actors, version, `deletedAt`). With `expectedVersion`, a mismatch throws `VersionConflictError` (code `version-conflict`, with `expectedVersion` and `actualVersion`); a missing row returns `undefined`.

## Soft delete cascade

`softDelete` also marks the rows of every table in `options.schema` that has `softDelete: true` and a foreign key to this table with `onDelete: 'cascade'`, recursively, using one timestamp for the whole cascade. `restore` brings back only the children whose `deletedAt` equals the parent's, so a child deleted earlier stays deleted. The cascade needs `schema` listed in the repository options and single-column primary keys. `hardDelete` relies on the database foreign keys.

## Cursor pagination

```ts
const page = await mine.connection({ first: 20, after: cursor, orderBy: [['name', 'asc']] });
page.edges; // [{ node, cursor }]
page.pageInfo; // { hasNextPage, hasPreviousPage, startCursor, endCursor }
```

Use exactly one of `first` or `last`, and `after` or `before` (not both). The primary key is appended to `orderBy` as the tie-breaker, so ties are stable forward and back. Cursors are opaque base64url strings; one that does not match the ordering throws `InvalidCursorError`.

Limits: order columns must be `not null`; timestamptz order columns should have millisecond precision (the option columns do); `hasPreviousPage` (with `after`) and `hasNextPage` (with `before`) mean "a cursor was given", not a counted check.

## Limits

- The `indexes` callback of `table()` sees only the declared columns, not the option columns.
- For tenant-filtered reads of relation trees use `db.scoped(tenantId)` ([relations](relations.md)). `createLoader` and `relational` are not wired to the scope: give them a scoped transaction executor with `scope: { column, value }`.
- The update patch type is not narrowed at type level; managed keys are rejected at run time.
