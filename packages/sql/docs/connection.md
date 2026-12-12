# Connection, transactions and errors

> The guides are being rewritten for the db-first API (`db.select`, `db.find`, tables named by their schema export; #13). Where an example here still shows `.run(executor)`, a table name argument or `relational`, read the README.

`createDb` opens a pool over `Bun.SQL`. PostgreSQL 17+ only.

```ts
import { createDb } from '@softistx/sql';

const db = createDb('postgres://user:pass@localhost:5432/app');
// or: createDb({ host, port, user, password, database, max: 10, tls: true })

const rows = await db.query<{ id: string }>('select id from users where email = $1', [email]);
await db.close();
```

`db.query(text, params)` binds `$1`, `$2`... as parameters. Never build SQL from user input.

## Transactions

```ts
const id = await db.transaction(async (tx) => {
	const [row] = await tx.query<{ id: string }>('insert into orders (n) values ($1) returning id', [1]);
	return row.id;
});
```

The transaction commits when the callback resolves and rolls back when it throws. Use `tx`, not `db`, inside it: `db` runs on another connection, outside the transaction.

### Savepoints

A `tx.transaction(fn)` call is a savepoint. If `fn` throws, only its work is rolled back and the error is rethrown; the outer transaction stays usable when the caller catches it. Calls nest to any depth.

```ts
await db.transaction(async (tx) => {
	await tx.query('insert into orders (n) values (1)');
	await tx.transaction((inner) => inner.query('insert into orders (n) values (1)')).catch(() => undefined);
	await tx.query('insert into orders (n) values (2)'); // still commits
});
```

### Isolation and retry

```ts
await db.transaction(fn, { isolation: 'serializable', retry: { attempts: 5, baseDelayMs: 20, maxDelayMs: 500 } });
```

- `isolation`: `'read committed'` (the PostgreSQL default), `'repeatable read'` or `'serializable'`.
- `retry`: `true` (3 attempts) or options. The whole callback runs again on `serialization-failure` (40001) and `deadlock-detected` (40P01), with full-jitter exponential backoff. Other errors are never retried. Retry applies to the top-level `db.transaction` only; a callback that is retried must be safe to run again (no side effect outside the database).

### SET LOCAL

`tx.setLocal(name, value)` runs `select set_config(name, value, true)`: both are bound parameters and the setting ends with the transaction. It is how a tenant or actor id reaches row-level security policies (`current_setting('app.tenant')`).

## Errors

A failure reported by the server is rethrown as a `DatabaseError` subclass; the driver error is its `cause`. Each has a stable `code`:

| Class | `code` | SQLSTATE |
| --- | --- | --- |
| `UniqueViolationError` | `unique-violation` | 23505 |
| `TenantNotSetError` | `tenant-not-set` | TN001 |
| `ForeignKeyViolationError` | `foreign-key-violation` | 23503 |
| `NotNullViolationError` | `not-null-violation` | 23502 |
| `CheckViolationError` | `check-violation` | 23514 |
| `SerializationFailureError` | `serialization-failure` | 40001 |
| `DeadlockError` | `deadlock-detected` | 40P01 |
| `DatabaseError` | `database-error` | any other |

Fields: `sqlState`, `constraint`, `table`, `column`, `columns` (the key columns of a unique or foreign key violation), `detail`.

```ts
import { isSqlError } from '@softistx/sql';

try {
	await db.query('insert into users (email) values ($1)', [email]);
} catch (error) {
	if (isSqlError(error, 'unique-violation') && error.constraint === 'users_email_key') {
		// tell the user the address is taken
	}
	throw error;
}
```

`isSqlError(error)` matches any mapped error; pass a code to narrow. `isRetryable(error)` is true for serialization failures and deadlocks.

## Running the specs

The specs need PostgreSQL. `bun run db:up` starts `postgres:17-alpine` on port 54329 (`bun run db:down` stops it). Set `SQL_TEST_URL` to use another server; without a reachable database the specs skip with a message. For specs of your own code, see the [testing guide](testing.md).

## Telemetry and slow queries

`createDb({ instrument })` takes an `Instrument` that wraps every query and
every transaction (a savepoint included), so the core has no telemetry
dependency. A hook gets the work as `next()` and must return its result.

```ts
import { createDb, slowQueryLogger } from '@softistx/sql';

const db = createDb({
  url,
  instrument: slowQueryLogger({
    thresholdMs: 500, // default
    log: ({ text, durationMs }) => console.warn(`slow query ${durationMs} ms: ${text}`),
  }),
});
```

`@softistx/sql/telemetry` adapts it to `@softistx/telemetry` (an optional peer):

```ts
import { composeInstruments } from '@softistx/sql';
import { telemetryInstrument } from '@softistx/sql/telemetry';

const db = createDb({
  url,
  instrument: telemetryInstrument({
    slowQuery: { thresholdMs: 250, log: (slow) => logger.warn('slow query', { ...slow }) },
    // includeParameters: true, // opt in: parameters can hold personal data
  }),
});
```

Each query is a `client` span named after its verb (`select`, `insert`...)
with `db.system=postgresql`, `db.query.text` (the statement, with `$1` markers),
`db.response.returned_rows`. Each transaction is a `transaction` span
(`db.transaction.isolation`, `db.transaction.attempt`, one span per retry) and
a nested one a `savepoint` span, parenting the queries run inside. A failure
marks the span as errored, with the SQLSTATE in `db.response.status_code`.
Parameters are never on the span or in the slow-query report unless
`includeParameters` is set (spans only). `composeInstruments(a, b)` runs
several instruments around the same work.
