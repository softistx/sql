# Relations

Relations are declared beside the tables, in the schema module, and read in one statement: `find` returns a typed tree built with correlated subqueries and `jsonb_agg`, never one query per level.

```ts
import { relations } from '@softistx/sql';
import { customers, orderLines, orders, products } from './schema';

export const orderRelations = relations(orders, ({ one, many }) => ({
	customer: one(customers, { from: orders.customerId, to: customers.id }),
	lines: many(orderLines, { from: orders.id, to: orderLines.orderId }),
}));
export const lineRelations = relations(orderLines, ({ one }) => ({
	product: one(products, { from: orderLines.productId, to: products.id }),
}));
```

Export each relation set from the schema module (the same module whose exports you pass to `createDb({ schema })`). `createDb` collects them: there is no registry to build and nothing else to pass.

## Declaring

- `one(target, { from, to })`: `from` is the foreign key on this table, `to` the column it points at. The result is `Row` (never `null`) when all of these hold: the foreign key column is `notNull()`, `to` is the target's whole primary key (the belongs-to direction), and the target has no soft delete. Otherwise it is `Row | null`:
  - a nullable foreign key;
  - a target with `softDelete: true`, whose row can be hidden;
  - the reverse direction (from a parent's key to a child's foreign key), where the child may not exist.
- `many(target, { from, to })`: `from` is this table's key, `to` the foreign key on the target. The result is an array, empty when there is no row.
- Many-to-many: add `through: { from, to }`, the join table's columns that point at this table and at the target (`to` is then the target's key).
- A relation may not be named like a column of its table.

```ts
import { relations, table, text, uuid, uuidPrimaryKey } from '@softistx/sql';

export const articles = table({ id: uuidPrimaryKey(), title: text().notNull() });
export const labels = table({ id: uuidPrimaryKey(), name: text().notNull() });
export const articleLabels = table({
	articleId: uuid().references(() => articles.id, { onDelete: 'cascade' }).notNull(),
	labelId: uuid().references(() => labels.id, { onDelete: 'cascade' }).notNull(),
});

export const articleRelations = relations(articles, ({ many }) => ({
	labels: many(labels, {
		from: articles.id,
		to: labels.id,
		through: { from: articleLabels.articleId, to: articleLabels.labelId },
	}),
}));
```

## Reading: `find` and `findFirst`

`db.find(table, options)` and `db.findFirst(table, options)` exist on a `Db` and on a `Tx` (inside a transaction, they read on its connection).

```ts
import { eq, gt } from '@softistx/sql';

const rows = await db.find(orders, {
	where: eq(orders.status, 'paid'),
	orderBy: { placedAt: 'desc' },
	limit: 20,
	with: {
		customer: true,
		lines: {
			where: (l) => gt(l.quantity, 0),
			orderBy: { quantity: 'desc' },
			limit: 5,
			with: { product: true },
		},
	},
});
rows[0]?.customer?.name; // string | undefined: customers have soft delete, so the row may be hidden
rows[0]?.lines[0]?.product?.sku;

const order = await db.findFirst(orders, { where: (o) => eq(o.number, 'A-1') }); // Row | undefined
```

- The result type is exact: only the relations asked for exist, and an unknown relation name is a type error at every depth.
- A relation's `where` is a function of the table under its query alias (so the same table can appear twice, such as a product and its parent). The root `where` takes an expression or the same function.
- `orderBy` is an object of columns; key order is the sort order. `limit` and `where` apply per parent row. `offset` is root-only.
- `bigint` and `numeric` columns travel as text inside the JSON and are rebuilt; `timestamptz` becomes a `Date`. Rows are validated against the derived schema outside production, like the query builder.
- `db.find(...).toSQL()` returns the statement and its parameters without running it.
- `find` and `findFirst` hide soft-deleted rows of the tables they read (the root and every related table); the repository's `withDeleted` is the way to see them.

## Batch loader

For resolvers that cannot use `with` (a GraphQL field resolved per parent), `db.loader(table, keyColumn, options?)` batches the lookups of one tick into one `key in (…)` statement and deduplicates them. Create one per request.

```ts
const linesOf = db.loader(orderLines, orderLines.orderId, {
	scope: { column: orderLines.organisationId, value: () => tenantId },
});
const lines = await linesOf.loadAll(orderId); // every row
const one = await db.loader(products, products.id).load(id); // first row
linesOf.clear(); // forget the cache
```

The scope value is added to the statement and is part of the cache key, so two tenants never share a result. Lookups with different scope values in one tick are separate statements. Row-level security itself is separate (it holds even without a scope).

## Scoped reads: `db.scoped(tenantId)`

`db.scoped(tenantId)` (and `tx.scoped(tenantId)`) returns `find`, `findFirst` and `loader`, typed like the db's own. On the db each statement runs in a transaction of its own that sets `app.tenant`; on a `Tx` it runs on that transaction, whose one tenant it sets or checks ([`tenant-mismatch`](troubleshooting.md#tenant-mismatch)), so row-level security passes with no manual `setLocal`, and it filters the tenant column in code as well: on the root table and on every related tenant table, many-to-many join tables included. Tables without a tenant are left alone, and the scoped `loader` adds its tenant scope on its own.

```ts
import { eq } from '@softistx/sql';

const mine = db.scoped(organisationId);
const rows = await mine.find(orders, { with: { lines: true } });
const order = await mine.findFirst(orders, { where: eq(orders.number, 'A-1') });
const linesOf = mine.loader(orderLines, orderLines.orderId); // no `scope` option needed
await db.transaction(async (tx) => tx.scoped(organisationId).find(orders));
```

- An empty tenant id throws `ScopeError`: [`scoped() needs a tenant id`](troubleshooting.md#scoped-needs-a-tenant-id).
- Plain `db.find` on a tenant table stays available for code that relies on row-level security alone. It needs `app.tenant` set by `db.transaction(fn, { tenant })` or `tx.setLocal`, or it fails with [`tenant-not-set`](troubleshooting.md#tenant-not-set).
- One transaction serves one tenant: inside a `Tx`, `tx.scoped(id)` sets `app.tenant` for the rest of that transaction (as a scoped repository does), and a scoped call for another tenant throws `tenant-mismatch`.

## Limits

- Two tables whose column maps are identical share their relation types: [troubleshooting](troubleshooting.md#two-tables-with-identical-columns-share-their-relations).
- Completion of relation names inside an empty `with: {}` is not guaranteed by the language service.
- Only `where`, `orderBy` and `limit` are offered inside a relation; `offset` is root-only.
