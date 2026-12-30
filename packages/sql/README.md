# @softistx/sql

A Bun-native, type-safe ORM for PostgreSQL, built on `Bun.SQL`. The schema is TypeScript, types are inferred, and nothing is generated.

```sh
bun add @softistx/sql
```

Requires Bun and PostgreSQL 15 or later. `zod` is a peer dependency.

## Quick start

Declare the tables. Each table is named after the key it is exported under (`orderLines` becomes `order_lines`), so no name is repeated.

```ts
// schema.ts
import { now, numeric, relations, table, text, timestamptz, uuid, uuidPrimaryKey } from '@softistx/sql';

export const customers = table(
	{
		id: uuidPrimaryKey(), // a uuid v7, generated in TypeScript
		organisationId: uuid().notNull(),
		name: text().notNull(),
		email: text().notNull(),
		createdAt: timestamptz().notNull().default(now()),
	},
	{ tenant: 'organisationId', softDelete: true, actors: true, version: true },
);

export const orders = table({
	id: uuidPrimaryKey(),
	customerId: uuid().references(() => customers.id).notNull(),
	total: numeric().notNull().default('0'), // a string: no precision lost
});

export const orderRelations = relations(orders, ({ one }) => ({
	customer: one(customers, { from: orders.customerId, to: customers.id }),
}));
```

Open a database, and read and write through it:

```ts
import { createDb, eq, gt } from '@softistx/sql';
import * as schema from './schema';
import { customers, orders } from './schema';

const db = createDb({ url: process.env['DATABASE_URL'] ?? '', schema });

// Ids come from your session and your request; they are uuids.
const organisationId = '0193a5c0-0000-7000-8000-000000000001';
const userId = '0193a5c0-0000-7000-8000-000000000002';
const orderId = '0193a5c0-0000-7000-8000-000000000003';

// A typed, SQL-shaped query: awaiting it runs it.
const big = await db.select({ id: orders.id, total: orders.total }).from(orders).where(gt(orders.total, '100')).limit(20);

// Relations come back as a typed tree, in one statement.
const rows = await db.find(orders, { with: { customer: true }, limit: 10 });
rows[0]?.customer?.name;

// A repository: tenant scope, soft delete, actors, optimistic version, cursor pagination.
const repo = db.repository(customers).scoped(organisationId, userId);
const ada = await repo.insert({ name: 'Ada', email: 'ada@example.com' });
await repo.update(ada.id, { name: 'Ada L.' }, { expectedVersion: ada.version });
const page = await repo.connection({ first: 20, orderBy: [['name', 'asc']] });

// A transaction, with a tenant for row level security.
await db.transaction(async (tx) => {
	await tx.update(orders).set({ total: '120' }).where(eq(orders.id, orderId));
}, { tenant: organisationId });
```

Generate and run the migrations (a reviewed SQL file per change):

```sh
softistx-sql migrate:generate --schema src/schema.ts --out db/migrations --name initial
softistx-sql migrate:run --url "$DATABASE_URL" --dir db/migrations
```

A complete, compiling tour is in [`examples/orders`](https://github.com/softistx/sql/tree/develop/packages/sql/examples/orders).

## What you get

- **Schema in TypeScript.** Tables, columns, indexes, foreign keys (indexed for you), enums, typed JSONB and full-text search vectors. `Row`, `Insert` and `Update` types and Zod schemas are derived. [Guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/schema.md).
- **A query builder and typed raw SQL.** Selects, joins (with table aliases for self-joins), aggregates, upserts, CTEs, JSON path operators, ranked search, and a `db.sql` template for the rest. Every statement is parameterised. [Guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/query.md).
- **Relations in one statement.** `one` and `many` (and many-to-many), `with` to any depth, a batch loader for resolvers. A `one` over a not-null foreign key is typed non-null. [Guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/relations.md).
- **Repositories.** Tenant scope enforced by row-level security and in code, soft delete with cascade, actor stamps, optimistic versions, cursor pagination. [Guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/repositories.md).
- **Multi-tenant by default.** `db.transaction(fn, { tenant })`, `db.scoped(tenant)`, RLS policies generated for you, and a `tenant-not-set` error instead of an empty result.
- **Connection and errors.** A pool on `Bun.SQL`, transactions with savepoints, isolation and bounded retries, and typed errors (`isSqlError(error, 'unique-violation')`). [Guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/connection.md).
- **Migrations you review.** Generated SQL diffs with rename detection, a committed snapshot, a checksummed runner under an advisory lock, TypeScript data migrations. [Guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/migrations.md).
- **A transactional outbox.** Write a message beside the change, relay it through LISTEN/NOTIFY, with retries, parking and purge, and a Redis queue adapter. [Guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/outbox.md).
- **Tests on a real database.** One ephemeral database per spec file, cloned from a template. [Guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/testing.md).
- **Telemetry.** Spans and a slow query log through `@softistx/sql/telemetry`.

PostgreSQL only, Bun only.

## Subpaths

| Import | Holds |
| --- | --- |
| `@softistx/sql` | `table`, columns, `createDb`, the query builder, `relations`, repositories, errors, types |
| `@softistx/sql/migrate` | `loadSchema`, `generateMigration`, `checkMigrations`, `migrate`; the `softistx-sql` CLI is its binary |
| `@softistx/sql/outbox` | the `outbox` table, `enqueue`, `createOutboxRelay`, `pgListener` |
| `@softistx/sql/outbox-redis` | `redisQueuePort`; `@softistx/redis` is an optional peer |
| `@softistx/sql/testing` | `createTestDatabases`, `useTestDb`, `requireDatabase` |
| `@softistx/sql/telemetry` | `telemetryInstrument`; `@softistx/telemetry` is an optional peer |

## Guides

[Schema](https://github.com/softistx/sql/blob/develop/packages/sql/docs/schema.md), [connection](https://github.com/softistx/sql/blob/develop/packages/sql/docs/connection.md), [queries](https://github.com/softistx/sql/blob/develop/packages/sql/docs/query.md), [relations](https://github.com/softistx/sql/blob/develop/packages/sql/docs/relations.md), [repositories](https://github.com/softistx/sql/blob/develop/packages/sql/docs/repositories.md), [migrations](https://github.com/softistx/sql/blob/develop/packages/sql/docs/migrations.md), [outbox](https://github.com/softistx/sql/blob/develop/packages/sql/docs/outbox.md), [testing](https://github.com/softistx/sql/blob/develop/packages/sql/docs/testing.md), [troubleshooting](https://github.com/softistx/sql/blob/develop/packages/sql/docs/troubleshooting.md) and the [roadmap](https://github.com/softistx/sql/blob/develop/packages/sql/docs/roadmap.md). They ship in the package too, under `node_modules/@softistx/sql/docs`.

## API

- Tables: `table`, `alias`, `uuid`, `uuidPrimaryKey`, `text`, `integer`, `bigint`, `numeric`, `boolean`, `timestamptz`, `enumeration`, `jsonb`, `searchVector`, `now`, `sqlExpr`, `unique`, `index`.
- Types: `Row`, `Insert`, `Update`, and `selectSchema`, `insertSchema`, `updateSchema`.
- Database: `createDb`, then on a `Db` or a `Tx`: `select`, `insert`, `update`, `delete`, `sql`, `find`, `findFirst`, `loader`, `repository`, `scoped`, `query`. `Db` adds `transaction` and `close`; `Tx` adds `setLocal`.
- Expressions: `eq ne gt gte lt lte between like ilike isNull isNotNull inArray notInArray exists and or not`, `count countDistinct sum avg min max`, `json*` and `matches`, `rank`, `excluded`, `cte`.
- Relations: `relations`, with `one` and `many`.
- Errors: every error extends `SqlError` with a stable `code`. `isSqlError(error, code)` narrows to the class of that code, `isRetryable`; `DatabaseError` and its subclasses, `VersionConflictError`, `TenantNotSetError`, `ScopeError`, `InvalidCursorError`, `RowValidationError`, `MigrationError`, and `UsageError` (`invalid-usage`, `tenant-mismatch`) for misuse.

## Traps

Each is a [troubleshooting](https://github.com/softistx/sql/blob/develop/packages/sql/docs/troubleshooting.md) entry.

- **`tenant-not-set`**: a tenant table was queried with no tenant. Use `db.transaction(fn, { tenant })`, `db.scoped(tenant)` or a scoped repository.
- **`tenant-mismatch`**: one transaction serves one tenant; `tx.scoped(b)` on a transaction that serves `a` throws. Use one transaction per tenant.
- **The app role must not be a superuser or hold `BYPASSRLS`**, or row-level security does nothing.
- **`update` and `delete` need a `where`**, or `.everyRow()` to mean every row (`.all()` always runs the statement and returns its rows).
- **`numeric` is a string** and `bigint` a `bigint`: no precision is lost, so do not expect a `number`.
- **Applied migrations are never edited**: add a new one. The runner refuses a changed checksum.
- **Two tables with identical columns share their relation types** (a known limit).
- **At-least-once delivery**: the outbox can send a message twice. Deduplicate on the record id.

## License

MIT
