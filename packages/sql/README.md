# @softistx/sql

A Bun-native, type-safe ORM for PostgreSQL, built on `Bun.SQL`. In design: the public surface lands slice by slice. See the [roadmap](https://github.com/softistx/sql/blob/develop/docs/roadmap.md).

```sh
bun add @softistx/sql
```

## Schema

Declare tables in TypeScript. Row, insert and update types are inferred and Zod schemas derived: no code generation.

```ts
import { z } from 'zod';
import {
	enumeration, index, insertSchema, jsonb, now, numeric, sqlExpr, table, text,
	timestamptz, unique, uuid, uuidPrimaryKey,
	type Insert, type Row, type Update,
} from '@softistx/sql';

// Tables are named by their export in the schema module: `orders` -> "orders",
// `orderLines` -> "order_lines". Force a name with `table({ ... }, { name: 'legacy' })`.
export const orders = table(
	{
		id: uuidPrimaryKey(), // uuid v7 generated in TypeScript
		organizationId: uuid().references(() => organizations.id, { onDelete: 'cascade' }).notNull(),
		number: text().notNull(),
		status: enumeration(['open', 'paid'] as const).notNull().default('open'),
		total: numeric().notNull().default('0'), // a string, to keep precision
		meta: jsonb(z.object({ source: z.string() })),
		createdAt: timestamptz().notNull().default(now()),
		deletedAt: timestamptz(),
	},
	{
		indexes: (c) => [
			unique(c.organizationId, c.number),
			index(c.createdAt).filter(sqlExpr('deleted_at is null')),
		],
	},
);

type OrderRow = Row<typeof orders>; // select
type NewOrder = Insert<typeof orders>; // organizationId and number required
type OrderPatch = Update<typeof orders>; // all optional, no id
const parsed = insertSchema(orders).parse(input);
```

See the [schema guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/schema.md).

## Connection and transactions

```ts
import { createDb, isSqlError } from '@softistx/sql';

import * as schema from './schema'; // tables and relations, exported

const db = createDb({ url: process.env.DATABASE_URL!, schema }); // a pool over Bun.SQL

await db.transaction(
	async (tx) => {
		await tx.setLocal('app.tenant', tenantId); // SET LOCAL, bound
		await tx.query('insert into orders (id) values ($1)', [id]);
		// A nested call is a savepoint: its failure leaves this transaction alive.
		await tx.transaction((inner) => inner.query('...')).catch(() => undefined);
	},
	// `tenant` also sets app.tenant for the transaction (set_config(..., true))
	{ isolation: 'serializable', retry: true }, // retries 40001 / 40P01, bounded, jittered
);

try {
	await db.query('insert into users (email) values ($1)', [email]);
} catch (error) {
	if (isSqlError(error, 'unique-violation')) console.log(error.constraint, error.columns);
}
await db.close();
```

See the [connection guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/connection.md).

## Queries

A typed, SQL-shaped builder and typed raw SQL. Every statement compiles to `{ text, params }` with `$n` parameters. Builders come from the db (or a transaction) and run when awaited; table names resolve through the db's schema.

```ts
import { and, count, eq, gt } from '@softistx/sql';

const paid = await db
	.select({ id: orders.id, who: customers.name }) // who: string | null
	.from(orders)
	.leftJoin(customers, eq(orders.customerId, customers.id))
	.where(and(eq(orders.status, 'paid'), gt(orders.total, '10')))
	.limit(20); // awaiting runs it; .first() / .all({ validate }) are the finishers

const [row] = await db.insert(customers).values({ name: 'Ada' }).returning();

const stats = await db.sql<{ id: string; n: number }>`
	select ${orders.id} as id, count(*)::int as n from ${orders} group by ${orders.id}`;
```

Selects, joins, aggregates, upserts, CTEs and raw SQL are in the [query guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/query.md). Returned rows are validated against the derived Zod schema outside production.

MIT

## Testing

`@softistx/sql/testing` gives each spec file its own database, cloned from a template built once (migrations or schema DDL, under an advisory lock) and dropped afterwards. Specs skip with a message when PostgreSQL is unreachable.

```ts
import { createTestDatabases } from '@softistx/sql/testing';

import * as schema from './schema';

const dbs = await createTestDatabases({ migrations: './migrations', schema });
describe.skipIf(!dbs.available)('orders', () => {
	const t = dbs.useTestDb(); // t.db is a Db on this file's own database
	test('works', async () => { await t.db.query('select 1'); });
});
```

See the [testing guide](https://github.com/softistx/sql/blob/develop/packages/sql/docs/testing.md).

## Relations

```ts
const orderRelations = relations(orders, ({ one, many }) => ({
	customer: one(customers, { from: orders.customerId, to: customers.id }),
	lines: many(orderLines, { from: orders.id, to: orderLines.orderId }),
}));
// createDb({ schema }) picks the relation sets up from the schema module.
const rows = await db.find(orders, { with: { customer: true, lines: { limit: 5 } } });
rows[0]?.lines; // typed array, one SQL statement
```

`db.loader(table, key, { scope })` batches per-request lookups, tenant-aware. `db.scoped(tenantId)` gives `find`, `findFirst` and `loader` that filter the tenant column of the root and of every related tenant table, and set `app.tenant` for row-level security. See [relations](docs/relations.md).

## Repositories

```ts
export const projects = table({ id: uuidPrimaryKey(), organisationId: uuid().notNull(), name: text().notNull() },
	{ tenant: 'organisationId', softDelete: true, actors: true, version: true });

const mine = db.repository(projects).scoped(organisationId, userId);
const row = await mine.insert({ name: 'Launch' });
await mine.update(row.id, { name: 'v2' }, { expectedVersion: row.version }); // VersionConflictError on mismatch
await mine.softDelete(row.id); // hidden, restorable, cascades along onDelete: 'cascade'
const page = await mine.connection({ first: 20, orderBy: [['name', 'asc']] }); // edges, cursors, pageInfo
```

`tenant` enables row level security (a policy the migration diff emits, reading `app.tenant` through a generated helper that raises `tenant-not-set` when it is unset) and every scoped call also filters by tenant in code. The application role must not be a superuser or hold BYPASSRLS. See [repositories](docs/repositories.md).

## Migrations

Generated SQL diffs, a committed snapshot and an advisory-locked, checksummed
runner. Destructive steps are written commented out for review.

```sh
sql migrate:generate --schema src/schema.ts --out db/migrations --name add_notes
sql migrate:check    --schema src/schema.ts --out db/migrations   # fails on drift
sql migrate:run      --url "$DATABASE_URL" --dir db/migrations    # one-shot service
```

```ts
import { migrate } from '@softistx/sql/migrate';

await migrate({ url: process.env.DATABASE_URL!, dir: 'db/migrations' });
```

TypeScript data migrations (`<timestamp>_<name>.ts` exporting `up(tx)`) run in
the same queue. See [docs/migrations.md](docs/migrations.md).
