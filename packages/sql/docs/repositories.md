# Repositories

`db.repository(table)` wraps a table with the writes and reads most services repeat: a tenant scope enforced twice (row level security and a predicate in code), soft delete with cascade, actor stamps, an optimistic version and cursor pagination. It exists on a `Db` and on a `Tx` (`tx.repository(table)` joins the transaction).

```ts
const repo = db.repository(customers).scoped(organisationId, userId); // tenant and actor
const ada = await repo.insert({
	name: 'Ada',
	email: 'ada@example.com',
	profile: { plan: 'pro', address: { street: '1 rue X', city: 'Douala', country: 'CM' }, tags: [] },
});
await repo.update(ada.id, { name: 'Ada L.' }, { expectedVersion: ada.version });
```

The cascade of a soft delete follows the foreign keys of the db's schema: there is nothing to list.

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

- `repo.scoped(tenantId, actor?)` runs every call in a transaction (on the `Tx` itself when the repository was built over one) that first sets `app.tenant` (`set_config(..., true)`), and adds `tenant = id` to the query. Inserts fill the tenant column; giving another tenant throws `ScopeError`.
- A repository on a table without a tenant (or `unscoped()`) runs a single-statement call, an `update` or a `softDelete` with nothing below it, on the db with no transaction. A multi-statement write, a soft-delete or restore that cascades, stays atomic. On a `Tx` the calls behave as before.
- A repository over a tenant table refuses unscoped calls with `ScopeError`. `repo.unscoped(actor?)` is the explicit opt-out (admin jobs, migrations). It still obeys RLS for the connection's role.
- `repo.scoped` on a table with no tenant option throws `ScopeError`, and so does an empty tenant id.
- `repo.withActor(actor)` stamps an actor on a repository that has no tenant.
- One transaction serves one tenant. A scoped call on a repository built over a `Tx` sets `app.tenant` when the transaction has none, and it stays; the same tenant again does nothing; another tenant throws `UsageError` with the code [`tenant-mismatch`](troubleshooting.md#tenant-mismatch). A table without a tenant column opens no transaction for a single statement.

```ts
const admin = db.repository(customers).unscoped(userId); // every tenant, on purpose
await admin.find({ where: { active: false }, limit: 100 });
```

## Row level security

The migration diff emits, for a `tenant` table, `enable` and `force row level security` and a policy `<table>_tenant` comparing the tenant column with `softistx_sql_tenant()::<type>`. That helper function, created once by the migration, reads `app.tenant` and raises `tenant-not-set` (SQLSTATE `TN001`, `TenantNotSetError`) when it is null or empty, so a query outside `db.transaction(fn, { tenant })` fails loudly instead of returning no row. See [`tenant-not-set`](troubleshooting.md#tenant-not-set) for the fix. A violation of the policy on write (SQLSTATE 42501) becomes `RowSecurityError` (code `row-security-violation`).

**Role requirement.** PostgreSQL skips RLS for superusers, for roles with `BYPASSRLS` and, without `force`, for the table owner. The application must connect as a role that is none of these: create a login role, grant it the table privileges, and run migrations with a different, owning role. The tests of this package connect as a non-superuser `sql_app` for the same reason.

## Methods

| Method | Does |
| --- | --- |
| `findById(id, { withDeleted? })` | one row or `undefined`; `id` is typed as the primary-key column (`IdOf<T>`), as in `update`, `softDelete`, `restore` and `hardDelete` |
| `findOne(where, { withDeleted? })` | the first row matching `where` |
| `find({ where, orderBy, limit, withDeleted })` | rows; `where` is an expression or an object of equalities (`null` is `is null`; an `undefined` value throws `UsageError`, since dropping it would match any row) |
| `insert(values)` and `insertMany(rows)` | fills the tenant, the actors and the timestamps; returns the row(s) |
| `update(id, patch, { expectedVersion, withDeleted })` | the updated row, or `undefined` when none matches |
| `softDelete(id)` and `restore(id)` | with cascade, see below |
| `hardDelete(id)` | a real delete; relies on the database foreign keys |
| `connection(args)` | cursor pagination, see below |

Soft-deleted rows are hidden unless `withDeleted: true`.

`patch` is `Update<T>` without the primary key and the managed columns (tenant, `deletedAt`, `deletedBy`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy`, `version`): the type refuses them, and a key that slips through (a cast, a spread of unknown data) throws `<table>.<key> is managed: update cannot set it`.

With `expectedVersion`, a mismatch throws `VersionConflictError`: see [troubleshooting](troubleshooting.md#version-conflict).

```ts
import { isSqlError } from '@softistx/sql';

const repo = db.repository(customers).scoped(organisationId, userId);
try {
	await repo.update(id, { name: 'New name' }, { expectedVersion: 3 });
} catch (error) {
	if (isSqlError(error, 'version-conflict')) console.log(error.expectedVersion, error.actualVersion);
	else throw error;
}
```

## Soft delete cascade

`softDelete` also marks the rows of every table of the db's schema that has `softDelete: true` and a foreign key to this table with `onDelete: 'cascade'`, recursively, using one timestamp for the whole cascade. `restore` brings back only the children whose `deletedAt` equals the parent's, so a child deleted earlier stays deleted. The cascade needs single-column primary keys.

```ts
const repo = db.repository(orders).scoped(organisationId, userId);
await repo.softDelete(orderId); // the order and, through the cascading foreign key, its soft-deletable children
await repo.restore(orderId);
```

## Cursor pagination

```ts
const customersRepo = db.repository(customers).scoped(organisationId);
const page = await customersRepo.connection({ first: 20, orderBy: [['name', 'asc']] });
page.edges; // [{ node, cursor }]
const next = await customersRepo.connection({
	first: 20,
	after: page.pageInfo.endCursor ?? undefined,
	orderBy: [['name', 'asc']],
});
next.pageInfo; // { hasNextPage, hasPreviousPage, startCursor, endCursor }
```

Use exactly one of `first` or `last`, and `after` with `first` or `before` with `last`. The primary key is appended to `orderBy` as the tie-breaker, so ties are stable forward and back. Cursors are opaque base64url strings; one that does not match the ordering throws `InvalidCursorError` ([troubleshooting](troubleshooting.md#the-cursor-is-not-valid-for-this-connection)).

Limits:
- order columns must be `not null`;
- timestamptz order columns must have millisecond precision (the option columns, written through `defaults.now()`, do): a value with microseconds can skip or repeat a row at a page edge ([troubleshooting](troubleshooting.md#rows-skipped-or-repeated-at-a-page-edge));
- `hasPreviousPage` (with `after`) and `hasNextPage` (with `before`) mean "a cursor was given", not a counted check.

## Limits

- The `indexes` callback of `table()` sees only the declared columns, not the option columns.
- For tenant-filtered reads of relation trees use `db.scoped(tenantId)` ([relations](relations.md#scoped-reads-dbscopedtenantid)).
- A repository needs exactly one primary key column. For a composite key `IdOf<T>` is `never`, so `findById`, `update` and the deletes refuse it at the type level: go through `where` instead.
