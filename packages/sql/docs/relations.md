# Relations

> The guides are being rewritten for the db-first API (`db.select`, `db.find`, tables named by their schema export; #13). Where an example here still shows `.run(executor)`, a table name argument or `relational`, read the README.

Relations are declared beside the schema and read in one statement: `find` returns a typed tree built with correlated subqueries and `jsonb_agg`, never one query per level.

```ts
import { defineRelations, relational, relations } from '@softistx/sql';

export const orderRelations = relations(orders, ({ one, many }) => ({
	customer: one(customers, { from: orders.customerId, to: customers.id }),
	lines: many(orderLines, { from: orders.id, to: orderLines.orderId }),
}));
export const lineRelations = relations(orderLines, ({ one }) => ({
	product: one(products, { from: orderLines.productId, to: products.id }),
}));

// Every table's relations, so nested `with` is typed at any depth.
export const registry = defineRelations(orderRelations, lineRelations /* … */);
```

## Declaring

- `one(target, { from, to })`: `from` is the foreign key on this table, `to` the column it points at. The result is `Row | null` when the foreign key column is nullable, `Row` when it is `notNull()`.
- `many(target, { from, to })`: `from` is this table's key, `to` the foreign key on the target. The result is an array, empty when there is no row.
- Many-to-many: add `through: { from, to }`, the join table's columns that point at this table and at the target (`to` is then the target's key).
- A relation may not be named like a column of its table.

## Reading

`relational(db, registry)` binds a `Db` or a `Tx` (bind the transaction to read inside it) and gives `find`, `findFirst` and `query`.

```ts
const rdb = relational(db, registry);

const orders = await rdb.find(orderTable, {
	where: eq(orderTable.status, 'open'),
	orderBy: { createdAt: 'desc' },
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
orders[0]?.lines[0]?.product.name; // string
```

- The result type is exact: only the relations asked for exist; an unknown relation name is a type error at every depth.
- A relation's `where` is a function of the table under its query alias (so the same table can appear twice, such as a product and its parent). The root `where` takes an expression or the same function.
- `orderBy` is an object of columns; key order is the sort order. `limit` and `where` apply per parent row.
- `bigint` and `numeric` columns travel as text inside the JSON and are rebuilt (`bigint`, string); `timestamptz` becomes a `Date`. Rows are validated against the derived schema outside production, like the query builder.
- `rdb.query(table, options).toSQL()` returns the statement and its parameters without running it.

## Batch loader

For resolvers that cannot use `with` (a GraphQL field resolved per parent), `createLoader` batches the lookups of one tick into one `key in (…)` statement and deduplicates them. Create one per request.

```ts
const linesOf = createLoader(db, orderLines, orderLines.orderId, {
	scope: { column: orderLines.organizationId, value: () => tenantId },
});
const lines = await linesOf.loadAll(order.id); // every row
const one = await createLoader(db, products, products.id).load(id); // first row
```

The scope value is added to the statement and is part of the cache key, so two tenants never share a result. Lookups with different scope values in one tick are separate statements. Row-level security itself is separate (it holds even without a scope).

## Limits

- Completion of relation names inside an empty `with: {}` is not guaranteed by the language service.
- Only `where`, `orderBy` and `limit` are offered inside a relation; `offset` is root-only.
