# Troubleshooting

One entry per error you can hit, headed by the message or code to search for. Every error this package throws extends `SqlError` and carries a stable `code`. Match it with `isSqlError(error, code)`: the guard narrows to the class of that code. `isSqlError(error)` alone narrows to `SqlError`.

```ts
import { isSqlError } from '@softistx/sql';

try {
	await db.insert(customers).values(input);
} catch (error) {
	if (isSqlError(error, 'unique-violation')) console.log(error.constraint, error.columns);
	else if (isSqlError(error, 'scope-required')) console.log(error.message); // ScopeError
	else throw error;
}
```

| Code | Class |
|---|---|
| `unique-violation`, `foreign-key-violation`, `not-null-violation`, `check-violation`, `serialization-failure`, `deadlock-detected`, `row-security-violation`, `tenant-not-set`, `database-error` | `DatabaseError` and its subclasses |
| `version-conflict` | `VersionConflictError` |
| `scope-required` | `ScopeError` |
| `invalid-cursor` | `InvalidCursorError` |
| `invalid-usage`, `tenant-mismatch` | `UsageError` |
| `row-validation` | `RowValidationError` |
| `checksum-mismatch`, `missing-file`, `out-of-order`, `duplicate-id`, `migration-failed` | `MigrationError` |

A `DatabaseError` carries `sqlState`, `constraint`, `table`, `column`, `columns`, `detail` and the driver error as `cause`.

### `UsageError`

Code `invalid-usage`. You called the package wrongly (a managed column in `update`, a missing `version` or `softDelete`, a bad `connection` argument, an unknown column or relation, `update` or `delete` without `where`, a table missing from the schema, a topic with no queue, a bigint inside a jsonb value, a table name over 58 bytes). The message says what to change; the entries below list them. It is a programming error: fix the call, do not catch it.

- [Database errors](#database-errors): unique, foreign key, not null, check, serialization, deadlock, row security
- [Tenant](#tenant): `tenant-not-set`, `tenant-mismatch`, `ScopeError`, `scoped()`
- [Repositories](#repositories): version conflict, managed columns, cursors
- [Queries and schema](#queries-and-schema)
- [Migrations](#migrations)
- [Outbox](#outbox)
- [Testing](#testing)

## Database errors

### `unique-violation`

SQLSTATE 23505, `UniqueViolationError`. An insert or update repeated a value of a unique constraint or index. `error.constraint` is its name and `error.columns` the columns when PostgreSQL reports them.

```ts
import { type Insert, isSqlError } from '@softistx/sql';

async function create(input: Insert<typeof customers>) {
	try {
		return await db.insert(customers).values(input).returning().first();
	} catch (error) {
		if (isSqlError(error, 'unique-violation')) return { taken: error.columns };
		throw error;
	}
}
```

To insert-or-update instead, use `onConflictDoUpdate` ([query guide](query.md#upsert)).

### `foreign-key-violation`

SQLSTATE 23503, `ForeignKeyViolationError`. The row points at a row that does not exist (insert), or a row still points at the one you delete (delete). Insert the parent first, or declare the foreign key `onDelete: 'cascade'`, or soft delete through a repository.

### `not-null-violation`

SQLSTATE 23502, `NotNullViolationError`. A `notNull()` column received `null` or nothing, with no default. `error.column` names it. A TypeScript default (`uuidPrimaryKey()`) is applied by the library, a SQL default (`now()`) by the database; a column with neither must be given.

### `check-violation`

SQLSTATE 23514, `CheckViolationError`. A `check` constraint failed, most often the one of an `enumeration` column: the value is not in the list. Parse input with `insertSchema(table)` first to get a field-level error ([schema guide](schema.md#derived-zod)).

### `serialization-failure` and `deadlock-detected`

SQLSTATE 40001 and 40P01. Two transactions conflicted and PostgreSQL aborted yours. Both are retryable: re-run the whole transaction.

```ts
import { eq } from '@softistx/sql';

await db.transaction(async (tx) => tx.update(orders).set({ status: 'paid' }).where(eq(orders.id, orderId)), {
	isolation: 'serializable',
	retry: true, // re-runs the function on the retryable errors
});
```

`isRetryable(error)` tells you whether an error is one of them when you retry by hand.

### `row-security-violation`

SQLSTATE 42501, `RowSecurityError`. A write was refused by a row-level security policy: the row's tenant is not the current one. Run the write in `db.transaction(fn, { tenant })` with the right tenant, or go through a scoped repository.

If nothing is ever refused, the connection role bypasses RLS: see [connection role](#rls-has-no-effect).

**Limit: the refusal is recognised from the server's English message.** SQLSTATE 42501 also means "permission denied", so a policy refusal is told apart by the text `row-level security` in the message. A server running with another `lc_messages` (for example `fr_FR.UTF-8`) words it differently, and the error surfaces as a generic `database-error` (`DatabaseError`) with the same `sqlState`. Keep the server's `lc_messages` on `C` or `en_US.UTF-8`, or match on `error.sqlState === '42501'` yourself.

### `database-error`

Any other SQLSTATE, as a plain `DatabaseError`. Read `error.sqlState` and `error.cause`.

## Transactions

### `A transaction was opened on a transaction handle from inside its own savepoint callback`

`UsageError`. Inside `tx.transaction(fn)`, `fn` opened another savepoint on the outer `tx`. Atomic repository calls (`update`, `softDelete`, …) open a savepoint too, so they count; so does awaiting, inside `fn`, a savepoint or atomic call started on the outer `tx` after `fn` began. The outer handle runs one savepoint at a time and is busy running `fn`, so the call would wait for itself. (A plain query on the outer `tx` does not wait: it runs inside the savepoint.) Use the handle the callback receives:

```ts
await db.transaction(async (tx) => {
	await tx.transaction(async (inner) => {
		await inner.query('select 1'); // not tx.query(...)
	});
});
```

## Tenant

### `tenant-not-set`

Message: `app.tenant is not set; run the query in db.transaction(fn, { tenant })`. SQLSTATE `TN001`, `TenantNotSetError`.

**When.** A query reached a table with the `tenant` option on a connection where `app.tenant` is null or empty (a pooled connection that once had a tenant reads back an empty string).

**Why.** The row-level security policy compares the tenant column with `softistx_sql_tenant()`, which raises instead of letting a query that forgot its tenant silently return no row.

**Fix.** Give the query its tenant:

```ts
await db.transaction(async (tx) => tx.find(orders), { tenant: organisationId }); // sets app.tenant for the transaction
await db.scoped(organisationId).find(orders); // find, findFirst, loader
await db.repository(orders).scoped(organisationId).find({}); // a repository
await db.transaction(async (tx) => {
	await tx.setLocal('app.tenant', organisationId); // by hand
	return tx.find(orders);
});
```

`isSqlError(error, 'tenant-not-set')` detects it. A database created before 1.0 gets the helper function at the next `migrate:generate`.

### `tenant-mismatch`

Message: `This transaction already serves tenant "<a>": one transaction serves one tenant, so "<b>" needs its own transaction.` `UsageError`, code `tenant-mismatch`.

**When.** `tx.scoped(b)` or a repository scoped to `b` ran on a transaction that already serves tenant `a`: opened with `{ tenant: a }`, set by an earlier scoped call (a released savepoint included), or set by hand with `setLocal('app.tenant', a)`.

**Why.** `app.tenant` is one setting per transaction, and the row-level security policy reads it. Switching it back and forth under parallel statements would let a statement run under the wrong tenant, so the package refuses the switch instead of guessing.

**Fix.** Use one transaction per tenant:

```ts
await db.transaction(async (tx) => tx.scoped("tenant-a").find(orders));
await db.transaction(async (tx) => tx.scoped("tenant-b").find(orders));
// or, outside a transaction, one statement per call:
const [mineA, mineB] = await Promise.all([db.scoped("tenant-a").find(orders), db.scoped("tenant-b").find(orders)]);
```

`isSqlError(error, 'tenant-mismatch')` detects it. A transaction that already serves a tenant takes `scoped` of that same tenant any number of times.

### RLS has no effect

Nothing is filtered or refused. PostgreSQL skips row-level security for superusers, for roles with `BYPASSRLS` and, without `force`, for the table owner. Connect the application as a role that is none of these, and run migrations with a different, owning role ([repositories](repositories.md#row-level-security)).

### `ScopeError`

Code `scope-required`. Match it with `isSqlError(error, 'scope-required')`. Messages:

- `<table> is a tenant table: use scoped(tenantId), or unscoped() on purpose`: you called a repository of a tenant table without a scope.

  ```ts
  await db.repository(orders).scoped(organisationId).find({});
  await db.repository(orders).unscoped().find({}); // on purpose: admin job, migration
  ```

- `<table> is not a tenant table`: `scoped()` on a table with no `tenant` option. Add the option, or use the repository without a scope.
- `<table>: <column> <value> is not the scoped tenant`: an insert carried another tenant's id. Leave the column out, the scope fills it.

### `scoped() needs a tenant id`

`ScopeError`, from `db.scoped('')`, `tx.scoped('')` and `repository.scoped('')`. The id is empty, usually because it is `undefined ?? ''` upstream. A scoped read with no tenant would otherwise run unfiltered or hit `tenant-not-set`, so it is refused early. Check the session before calling:

```ts
if (!organisationId) throw new Response('no organisation selected', { status: 400 });
const mine = db.scoped(organisationId);
```

### A bigint inside a jsonb value

`UsageError`: `A bigint cannot be stored in a jsonb value (at "<key>")`. JSON has no bigint, so a jsonb column (and a jsonb path operand or an outbox payload) refuses one. Convert it first: `String(n)` to keep every digit, or `Number(n)` when it is small.

### Table name too long

`UsageError` from `snapshotOf` (and so `migrate:generate`): `Table name "<name>" is <n> bytes ... at most 58 bytes`. PostgreSQL keeps 63 bytes of an identifier and `<table>_pkey` needs 5 more, so a longer table name would break the renames of what is named after it. Shorten the table's key or `name`.

## Repositories

### Version conflict

`<table> <id> is at version <actual>, not <expected>`. Code `version-conflict`, `VersionConflictError` with `table`, `id`, `expectedVersion`, `actualVersion`. `update(id, patch, { expectedVersion })` found the row at another version: someone updated it since you read it. Reload and let the user reapply the change.

```ts
import { VersionConflictError } from '@softistx/sql';

async function rename(row: { id: string; version: number }) {
	const repo = db.repository(customers).scoped(organisationId, userId);
	try {
		return await repo.update(row.id, { name: 'New' }, { expectedVersion: row.version });
	} catch (error) {
		if (error instanceof VersionConflictError) return { reload: error.actualVersion };
		throw error;
	}
}
```

A missing row is not a conflict: `update` returns `undefined`.

### `<table>.<column> is managed: update cannot set it`

The patch carried the primary key, the tenant, `deletedAt`, `deletedBy`, `createdAt`, `createdBy`, `updatedAt`, `updatedBy` or `version`. The repository owns them. The type already refuses them, so this comes from a cast or a spread of untyped input. Pick the fields explicitly.

### `<table> has no version: add version: true` and `<table> has no soft delete: add softDelete: true`

`expectedVersion`, `softDelete`, `restore` or `withDeleted` used on a table without the option. Add `version: true` or `softDelete: true` to the table's options and generate a migration.

### `The cursor is not valid for this connection`

Code `invalid-cursor`, `InvalidCursorError`. The cursor was altered, or built for another `orderBy`. A cursor is valid only with the ordering that produced it: keep `orderBy` identical between pages, and throw a stale cursor away.

### Rows skipped or repeated at a page edge

**Limit: keyset cursors carry millisecond precision.** A cursor stores a `timestamptz` order column as a JavaScript date, which has no microseconds. A value written with microseconds (for example by `now()` in SQL, or a `default now()` set outside the library) can then compare unequal to its own cursor, so a row at a page boundary is skipped or returned twice. Values written through `defaults.now()` have millisecond precision and are safe. Order by such a column only when its values are written by the library or truncated (`date_trunc('milliseconds', col)`), or order by a column that has no sub-millisecond part.

### Connection arguments

Plain `Error`s, raised before any query:

| Message | Fix |
| --- | --- |
| `connection needs exactly one of first and last` | pass `first` (forward) or `last` (backward), not both or none |
| `first goes with after, not before` | use `after` with `first` |
| `last goes with before, not after` | use `before` with `last` |
| `first and last are non-negative integers` | pass a whole number of 0 or more |
| `<table>.<column> is nullable: a connection orders by not null columns` | order by a `notNull()` column: a null has no place in a cursor |
| `<table>: repositories need exactly one primary key column` | a repository (and the cascade) needs a single-column key |

## Queries and schema

### `Two tables are named "…" in this query: give one an alias`

Code `invalid-usage`. A table, or an alias name, appears twice in `from` and the joins. Give the second reference its own name with [`alias`](query.md#table-aliases): `.innerJoin(alias(orderLines, 'other'), …)`.

### `Two tables have the key "…" in this query's rows: use another alias name`

Code `invalid-usage`. In a select of all columns over several tables, each row is keyed by the alias name or the table's key in the schema, and an alias was named like the key of another table (`orderLines` for `order_lines`). Rename the alias, or select named columns.

### `… does not take an alias ("…"): pass the table itself`

Code `invalid-usage`. An [alias](query.md#table-aliases) was given to `insert`, `update`, `delete`, `find`, `loader`, `repository` or `relations`. Aliases are for `from` and `join`; TypeScript already refuses these calls.

### `Alias name "…" …`

Code `invalid-usage`. `alias()` refused the name: it is empty, contains `.` or a NUL, is `__proto__`, or is longer than 63 bytes, which PostgreSQL would cut short.

### `update without where would touch every row: add where(...) or everyRow()`

`UsageError`; `delete` likewise. The statement has no `where`. Add one, or say you mean every row with `.everyRow()`:

```ts
import { eq } from '@softistx/sql';

await db.delete(orderLines).where(eq(orderLines.orderId, orderId));
await db.delete(orderLines).everyRow(); // every row, on purpose
```

`.all()` keeps one meaning everywhere: run the statement and return its rows.

A condition that reduces to `true` is refused the same way: `where(and())`, `and(undefined, undefined)` (every optional filter left out) or `notInArray(col, [])`. Guard the call, or add `.everyRow()` when every row is the point:

```ts
import { and, eq } from '@softistx/sql';

declare const status: 'paid' | undefined;
const filter = and(status ? eq(orders.status, status) : undefined);
if (filter.matchesAll) throw new Error('refusing to cancel every order');
await db.update(orders).set({ status: 'cancelled' }).where(filter);
```

### `<table>: where.<column> is undefined, which would match any row`

`UsageError` from a repository's `findOne`, `find` or `connection`. An object `where` holds equalities, and `{ email: undefined }` would have dropped the filter and matched any row. Pass the value, `null` for `is null`, or leave the key out on purpose:

```ts
declare const repo: ReturnType<typeof db.repository<typeof customers>>;
declare const wanted: string | undefined;
const customer = wanted === undefined ? undefined : await repo.findOne({ email: wanted });
```

### `insert needs values(...)` and `set(...) needs at least one value`

Add `.values(row)` to the insert, or at least one column to `.set({...})`.

### `This SQL fragment is not bound to a db: write it with db.sql or tx.sql.`

A fragment built elsewhere was awaited. Only fragments from `db.sql` or `tx.sql` can run. A fragment can be nested inside another that is bound.

### `Column "<name>" is not in this query`

A column of a table that is not in the query's `from` or joins was used in `select`, `where` or `orderBy`. Join the table first. A CTE column is usable only in the query that uses the CTE.

### `A CTE needs named fields: select({ ... })`

`cte(name, query)` was given a `select()` with no picked columns. Pick and name them.

### `Unknown relation "<name>" on table <table>`

`find` or `findFirst` asked for a relation that is not declared. Declare it with `relations(...)` and export it from the schema module ([relations](relations.md)).

### `Unknown column "<name>" in orderBy of <table>`

`orderBy` named a column the table lacks. The key is the property name (`createdAt`), not the SQL name.

### `Table <name> is not in this db's schema: export it from the schema module`

A table was used with a db that was not given it. Export the table from the module you pass as `schema`, and import the table from there.

### `Table <name> is exported under two names` and `Two tables are named "<name>"`

The names come from the export keys, and two tables would end up with one SQL name. Export each table once, or set `{ name: 'other_name' }` in the options of one.

### `Column "<name>" of <table> is added by a table option`

You declared `deletedAt`, `createdAt`, `version`… by hand while `softDelete`, `timestamps`, `actors` or `version` adds it. Remove your column or the option.

### `Tenant column "<name>" of <table> is missing.`

`tenant: 'organisationId'` names a column that does not exist. Declare a `uuid().notNull()` column of that name.

### Search vector errors

`searchVector({ from, language })` was given a language that is not a PostgreSQL text search configuration (`french`, `english`, `simple`…), no source column, or a source that is not a column of the table. Name existing columns and a configuration name.

### Two tables with identical columns share their relations

**Known limit.** Relation types are matched on the column map of a table. Two tables declared with exactly the same columns (same names, types and nullability) are the same type to TypeScript, so a relation declared on one is offered on the other, and a mix-up compiles. At run time each table keeps its own relations; only the types blur.

```ts
import { table, text, uuidPrimaryKey } from '@softistx/sql';

const columns = () => ({ id: uuidPrimaryKey(), name: text().notNull() });
export const drafts = table(columns());
export const archived = table(columns()); // the same column map as drafts
```

Make the maps differ: a column of its own (`archivedAt`), or keep a single table with a `status`. A soft-delete option is not enough, because it adds the same columns to both.

### `RowValidationError`

Outside production, a row did not match the schema derived from its table, `index` is the row and `issues` the Zod issues. The database holds a value the schema forbids (a jsonb document written by another version of the app, a changed enum). When the rows came from an insert, update or delete with `returning`, the message says whether the write was committed (the statement ran outside a transaction) or still belongs to the current transaction, and `error.write` is `'committed'` or `'uncommitted'`. Fix the data or the schema. To skip the check: `createDb({ validate: false })`, `setRowValidation(false)` or `.all({ validate: false })`.

## Migrations

### `Migration <id>_<name> was edited after it was applied. Migrations are append-only: add a new one.`

`MigrationError`, code `checksum-mismatch`. An applied file differs from what the database recorded. Restore the file (`git checkout`) and put the change in a new migration.

### `Migration <id> is applied but its file is missing.`

Code `missing-file`. The file was deleted or the runner points at another directory. Restore it, or check `--dir`.

### `Migrations <file> and <file> share the id <id>: give one a new timestamp.`

Code `duplicate-id`, thrown before anything runs. Two files start with the same 14-digit timestamp (two branches generated a migration in the same second, or a file was copied). Rename one with a later timestamp; if neither was applied the order is yours to pick.

### `Migration <id> is older than the last applied one`

Code `out-of-order`. A branch added a migration with an older timestamp than one already applied. Rename the file with a new timestamp (it was never applied here) and run again.

### `Migration <id> failed and was rolled back: <reason>`

Code `migration-failed`. The file's SQL (or `up(tx)`) raised; its transaction was rolled back and the queue stopped. Fix the file (it was not applied, so editing it is allowed) and run again.

### The runner waits and prints nothing

Another runner holds the advisory lock (`MIGRATION_LOCK_KEY`, 7283410956), by design: concurrent runners queue up. Wait for it, or find the other session:

```sql
select pid, state, query_start from pg_stat_activity where query like '%pg_advisory_lock%';
```

A run that was killed releases the lock with its connection. To use another key (two apps in one database), pass `lockKey` to `migrate()`.

### `<path> does not export up(tx).`

A `.ts` data migration must `export async function up(tx: Tx)`.

### `Missing --schema`, `--out`, `--url` or `--dir`

The CLI needs the flag named in the message. See [migrations](migrations.md).

### `Rename ... matches nothing in the last snapshot.` and `Invalid rename "..."`

`--rename` names a table or column that the last snapshot does not hold, or is not written `table.old=new` (column) or `old=new` (table). Check the snapshot's names, which are the SQL names.

### `Unsupported snapshot version`

`snapshot.json` was written by a newer version of the package. Upgrade `@softistx/sql`.

### `No table exported by <module>.`

`--schema` points at a module that exports no `table(...)`. Point it at the schema module.

## Outbox

### `No queue is registered for topic "<topic>".`

`redisQueuePort` received a message whose topic has no entry in `queues`. The relay treats it as a failed send: the row is retried with backoff and, after `maxAttempts`, parked with this text in `last_error`. Register the topic, then clear the park:

```ts
import { redisQueuePort } from '@softistx/sql/outbox-redis';

declare const orderQueue: { add(data: unknown, opts: { id: string }): Promise<unknown> };
declare const mailQueue: typeof orderQueue;
const port = redisQueuePort({ queues: { 'order-confirmed': orderQueue, mails: mailQueue } });
```

```sql
update outbox set failed_at = null, attempts = 0 where failed_at is not null and topic = 'order-confirmed';
```

A topic named like an `Object.prototype` member (`toString`) is looked up as an own key only, so it fails the same way unless you registered it.

### Messages are delayed by seconds

The relay is polling: without `listener: pgListener(url)` it wakes every `pollIntervalMs` (5 s). Pass the listener, and the same `channel` to `enqueue` and the relay when you set one.

### The relay stops sending a row

After `maxAttempts` (10) the row is parked (`failed_at`, `last_error`) and never claimed again. Fix the cause, then clear `failed_at` as above. Rows are never purged while parked.

## Testing

### `useTestDb(): the database exists only inside the tests.`

`t.db` was read outside a `test`, `beforeAll`, `beforeEach`… Read it inside them, not at the top of the `describe`.

### `[skip] ...` (the suite is skipped)

`createTestDatabases` could not reach a server, so `dbs.available` is `false` and `describe.skipIf(!dbs.available)` skips the suite. Start one and set `SQL_TEST_URL` (default `postgres://postgres:postgres@localhost:54329/postgres`); the role needs `CREATEDB`.
