# Connection, transactions and errors

`createDb` opens a pool over `Bun.SQL`. PostgreSQL 17+ only.

```ts
import { createDb } from '@softistx/sql';
import * as schema from './schema'; // every table and relation set, exported

const db = createDb({ url: process.env['DATABASE_URL'] ?? '', schema });
// or: createDb({ host, port, user, password, database, max: 10, tls: true, schema })
// or, without a schema: createDb('postgres://user:pass@localhost:5432/app')

const rows = await db.query<{ id: string }>('select id from customers where email = $1', [email]);
await db.close();
```

`schema` is the module that exports your tables. It names them (see the [schema guide](schema.md#tables-and-names)) and gives `find` and `repository` their types. A `Db` and a `Tx` (the transaction handle) share the same operations:

| Operation | What it does | Guide |
|---|---|---|
| `select`, `insert`, `update`, `delete` | typed, SQL-shaped builders | [query](query.md) |
| `sql` | typed raw SQL, a tagged template | [query](query.md#raw-sql) |
| `find`, `findFirst` | a table and its relations, one statement | [relations](relations.md) |
| `loader` | per-request batching of lookups | [relations](relations.md#batch-loader) |
| `repository` | tenant scope, soft delete, versions, pages | [repositories](repositories.md) |
| `scoped(tenantId)` | `find`, `findFirst` and `loader` limited to one tenant | [relations](relations.md#scoped-reads) |
| `query(text, params)` | a raw statement with `$1`, `$2` parameters | below |

Builders are thenable: awaiting one runs it. `.all()` and `.first()` run it explicitly, `.toSQL()` shows `{ text, params }` without running. Never build SQL text from user input; values go through parameters.

## Options

| Option | Meaning |
|---|---|
| `schema` | the schema module; names tables, relations and repositories |
| `url` or `host`, `port`, `user`, `password`, `database` | where to connect |
| `max` | pool size |
| `idleTimeoutSeconds`, `connectionTimeoutSeconds` | `Bun.SQL` timeouts |
| `tls` | TLS on or off |
| `instrument` | wraps every query and transaction, see [telemetry](#telemetry-and-slow-queries) |
| `validate` | row validation for this db: on outside production by default |

`bigint` columns decode to `BigInt` and `numeric` to a string, matching the derived Zod schemas.

## Transactions

```ts
const orderId = await db.transaction(async (tx) => {
	const [order] = await tx.insert(orders).values({ organisationId, customerId: id, number: 'A-1' }).returning({ id: orders.id });
	return order?.id;
});
```

The transaction commits when the callback resolves and rolls back when it throws. Use `tx`, not `db`, inside it: `db` runs on another connection, outside the transaction.

### Savepoints

A `tx.transaction(fn)` call is a savepoint. If `fn` throws, only its work is rolled back and the error is rethrown; the outer transaction stays usable when the caller catches it. Calls nest to any depth. Savepoints of one `tx` run one at a time, in call order, so two savepoints never release or roll back each other. Plain statements (`tx.query`, the builders, `setLocal`, a loader) are not queued: PostgreSQL runs one statement stream per connection, so a statement issued in parallel with a savepoint on the same `tx` runs inside that savepoint, and a failing savepoint rolls it back with the rest. Inside a savepoint callback use the `inner` handle you are given; a `tx.transaction(...)` issued on the outer handle from inside its own callback would wait for itself, so it throws a `UsageError` at once instead of hanging. For the same reason, never await, inside a savepoint callback, a savepoint or an atomic repository call (`update`, `softDelete`, …) that was started on the outer `tx` after the callback began: it queues behind the callback. The tenant changes only through `tx.setLocal('app.tenant', …)` or the `{ tenant }` option, never through raw SQL, which the tenant cache would not see.

```ts
await db.transaction(async (tx) => {
	await tx.query('insert into organisations (id, name) values (gen_random_uuid(), $1)', ['a']);
	await tx.transaction((inner) => inner.query('select 1/0')).catch(() => undefined);
	await tx.query('insert into organisations (id, name) values (gen_random_uuid(), $1)', ['b']); // still commits
});
```

### Isolation and retry

```ts
await db.transaction(
	async (tx) => tx.query('select 1'),
	{ isolation: 'serializable', retry: { attempts: 5, baseDelayMs: 20, maxDelayMs: 500 } },
);
```

- `isolation`: `'read committed'` (the PostgreSQL default), `'repeatable read'` or `'serializable'`; any other value throws `UsageError` at run time, before it reaches SQL.
- `retry`: `true` (3 attempts) or options. The whole callback runs again on `serialization-failure` (40001) and `deadlock-detected` (40P01), with full-jitter exponential backoff. Other errors are never retried. Retry applies to the top-level `db.transaction` only, and a retried callback must be safe to run again: no side effect outside the database.

### Tenant and SET LOCAL

`{ tenant }` sets `app.tenant` for the transaction (`set_config(..., true)`), which is what row-level security policies read:

```ts
await db.transaction(async (tx) => tx.find(orders), { tenant: organisationId });
```

**One transaction serves one tenant.** The first `tx.scoped(id)` or scoped repository call on a transaction with no tenant sets it (`set_config(..., true)`, once) and it stays for the rest of the transaction, savepoints included. A call for the same tenant does nothing. A call for another tenant throws a `UsageError` with the code [`tenant-mismatch`](troubleshooting.md#tenant-mismatch): open a second transaction for the second tenant. Nothing is switched back and forth, so no savepoint or restore is involved, and `Promise.all` over scoped calls of one tenant is safe. `db.scoped(id)` on the db itself opens a transaction of its own per statement, as before.

`tx.setLocal(name, value)` runs `select set_config(name, value, true)` for any other setting; name and value are bound and the setting ends with the transaction. Without a tenant, a query on a tenant table raises [`tenant-not-set`](troubleshooting.md#tenant-not-set).

## Errors

A failure reported by the server is rethrown as a `DatabaseError` subclass; the driver error is its `cause`. Each has a stable `code`:

| Class | `code` | SQLSTATE |
|---|---|---|
| `UniqueViolationError` | `unique-violation` | 23505 |
| `ForeignKeyViolationError` | `foreign-key-violation` | 23503 |
| `NotNullViolationError` | `not-null-violation` | 23502 |
| `CheckViolationError` | `check-violation` | 23514 |
| `SerializationFailureError` | `serialization-failure` | 40001 |
| `DeadlockError` | `deadlock-detected` | 40P01 |
| `RowSecurityError` | `row-security-violation` | 42501 |
| `TenantNotSetError` | `tenant-not-set` | TN001 |
| `VersionConflictError` | `version-conflict` | none (raised by repositories) |
| `DatabaseError` | `database-error` | any other |

The package's own errors (`ScopeError`, `InvalidCursorError`, `UsageError`, `RowValidationError`, `MigrationError`) share the base `SqlError` and have codes too (`scope-required`, `invalid-cursor`, `invalid-usage`, `tenant-mismatch`, `row-validation`, `checksum-mismatch`, `missing-file`, `out-of-order`, `duplicate-id`, `migration-failed`).

Fields: `code`, `sqlState`, `constraint`, `table`, `column`, `columns` (the key columns of a unique or foreign key violation), `detail`.

```ts
import { isRetryable, isSqlError } from '@softistx/sql';

try {
	await db.insert(customers).values({ organisationId, name: 'Ada', email, profile: { plan: 'free', address: { street: '1 rue X', city: 'Douala', country: 'CM' }, tags: [] } });
} catch (error) {
	if (isSqlError(error, 'unique-violation') && error.columns?.includes('email')) {
		// tell the user the address is taken
	}
	if (isRetryable(error)) {
		// a serialization failure or a deadlock: run the transaction again
	}
	throw error;
}
```

`isSqlError(error)` matches any error this package throws (a `SqlError`); pass a code to narrow to the class of that code (`isSqlError(error, 'version-conflict')` is a `VersionConflictError`). `isRetryable(error)` is true for serialization failures and deadlocks. Only the database errors carry `sqlState` and `constraint`: see [troubleshooting](troubleshooting.md) for each code.

## Telemetry and slow queries

`createDb({ instrument })` takes an `Instrument` that wraps every query and every transaction (a savepoint included), so the core has no telemetry dependency. A hook gets the work as `next()` and must return its result.

```ts
import { createDb, slowQueryLogger } from '@softistx/sql';

const db = createDb({
	url: process.env['DATABASE_URL'] ?? '',
	instrument: slowQueryLogger({
		thresholdMs: 500, // default
		log: ({ text, durationMs }) => console.warn(`slow query ${durationMs} ms: ${text}`),
	}),
});
```

`@softistx/sql/telemetry` adapts it to `@softistx/telemetry` (an optional peer):

```ts
import { createDb } from '@softistx/sql';
import { telemetryInstrument } from '@softistx/sql/telemetry';

const db = createDb({
	url: process.env['DATABASE_URL'] ?? '',
	instrument: telemetryInstrument({
		slowQuery: { thresholdMs: 250, log: (slow) => console.warn('slow query', slow) },
		// includeParameters: true, // opt in: parameters can hold personal data
	}),
});
```

Each query is a `client` span named after its verb (`select`, `insert`...) with `db.system=postgresql`, `db.query.text` (the statement, with `$1` markers) and `db.response.returned_rows`. Each transaction is a `transaction` span (`db.transaction.isolation`, `db.transaction.attempt`, one span per retry) and a nested one a `savepoint` span, parenting the queries run inside. A failure marks the span as errored, with the SQLSTATE in `db.response.status_code`. Parameters are never on the span or in the slow-query report unless `includeParameters` is set (spans only). `composeInstruments(a, b)` runs several instruments around the same work.

## Running the specs

The package's own specs need PostgreSQL. `bun run db:up` starts `postgres:17-alpine` on port 54329 (`bun run db:down` stops it). Set `SQL_TEST_URL` to use another server; without a reachable database the specs skip with a message. For specs of your own code, see the [testing guide](testing.md).
