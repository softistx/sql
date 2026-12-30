# Query guide

A typed, SQL-shaped query builder and typed raw SQL, both on the schema's tables. Builders come from the db (or a transaction) and run when awaited. Every statement compiles to `{ text, params }` with `$n` placeholders: a value is never written into the text. Results come back in camelCase.

```ts
import { and, eq, gt } from '@softistx/sql';

const q = db
	.select({ id: orders.id, total: orders.total })
	.from(orders)
	.where(and(eq(orders.status, 'paid'), gt(orders.total, '10')))
	.orderBy(orders.createdAt, 'desc')
	.limit(20);

q.toSQL(); // { text: 'select … where (("orders"."status" = $1) and …) … limit $3', params: ['paid', '10', 20] }
const rows = await q; // { id: string; total: string }[]
```

## Running

- Awaiting a builder runs it. `.all()` does the same explicitly and `.first()` returns the first row or `undefined`. Both take `{ validate }`.
- A mutation without `returning()` resolves to `{ count }`: the driver's affected-row count.
- `.toSQL()` compiles without running.
- The same builders exist on a transaction: `tx.select(...)`, `tx.insert(...)`. They run on its connection.

```ts
import { eq } from '@softistx/sql';

const first = await db.select().from(customers).where(eq(customers.email, email)).first();
const { count } = await db.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, orderId));
```

## Select

```ts
import { count } from '@softistx/sql';

await db.select().from(orders); // every column, flat: Row<typeof orders>[]
await db.select({ id: orders.id, n: count() }).from(orders).groupBy(orders.id); // named columns and aggregates
```

- `where(condition)` (several calls are joined with `and`), `groupBy(...cols)`, `having(condition)`, `orderBy(colOrAggregate, 'asc' | 'desc')`, `limit(n)`, `offset(n)`, `distinct()`.
- `innerJoin(table, on)` and `leftJoin(table, on)`. Columns of a left-joined table are typed `| null`.
- **Select all with joins** returns one nested object per table, keyed by the table's key in the schema (`orderLines`, not `order_lines`). A left-joined table whose columns are all null becomes `null`:

```ts
import { eq } from '@softistx/sql';

const rows = await db
	.select()
	.from(orders)
	.innerJoin(orderLines, eq(orderLines.orderId, orders.id))
	.leftJoin(customers, eq(orders.customerId, customers.id));
rows[0]?.orders.number;
rows[0]?.orderLines.quantity;
rows[0]?.customers?.name;
```

A table named twice in one query needs an [alias](#table-aliases).

## Table aliases

`alias(table, name)` is a second reference to a table, with its own columns. Use it to join a table to itself, or one table twice.

```ts
import { alias, eq, gt } from '@softistx/sql';

const line = alias(orderLines, 'line');
const other = alias(orderLines, 'other');

// Pairs of lines of one order, the second one dearer.
const pairs = await db
	.select({ line: line.id, dearer: other.id })
	.from(line)
	.leftJoin(other, eq(other.orderId, line.orderId))
	.where(gt(other.unitPrice, line.unitPrice));
pairs[0]?.line; // string
pairs[0]?.dearer; // string | null: `other` is left-joined, `line` is not
```

- The SQL is `"order_lines" as "line"`, and every column of the reference is written `"line"."…"`. Raw SQL does the same: `${line}` writes the table and its alias, `${line.id}` the column.
- A select of all columns keys each alias's object by its name (`rows[0]?.other?.quantity`).
- Two references of one table have separate types: a left join of one does not make the other `| null`. Write the name as a literal, since a `string` variable cannot tell two aliases apart.
- A name is quoted like any identifier. It may not be empty, contain `.` or a NUL, be `__proto__`, or be longer than 63 bytes, the limit of PostgreSQL.
- Two references with the same name in one query are refused. Each subquery has its own names.
- An alias is for reading: `from` and `join`. `insert`, `update`, `delete`, `find`, `findFirst`, `loader`, `repository` and `relations` take the table itself.
- A CTE can be aliased like a table.

## Conditions

`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `between(col, low, high)`, `like`, `ilike`, `isNull`, `isNotNull`, `inArray(col, values | subquery)`, `notInArray`, `exists(subquery)`, and `and(...)`, `or(...)`, `not(c)`. `and` and `or` skip `undefined` entries, so optional filters read naturally. `eq(col, null)` is `is null`. The right side is typed by the left column and may be another column.

```ts
import { and, eq, ilike, inArray } from '@softistx/sql';

declare const status: 'paid' | undefined;
await db
	.select({ id: orders.id })
	.from(orders)
	.where(and(status ? eq(orders.status, status) : undefined, ilike(orders.number, 'A-%'), inArray(orders.customerId, [id])));
```

## JSONB paths

Over a `jsonb(schema)` column, keys are checked against the schema and results are typed:

```ts
import { jsonContains, jsonGet, jsonPath, jsonText } from '@softistx/sql';

await db
	.select({
		city: jsonPath(customers.profile, ['address', 'city']), // #>  : string | null
		plan: jsonGet(customers.profile, 'plan'), // ->  : 'free' | 'pro' | null
		planText: jsonText(customers.profile, 'plan'), // ->> : string | null
	})
	.from(customers)
	.where(jsonContains(customers.profile, { plan: 'pro' })); // @>
```

`jsonGet` (`->`), `jsonText` (`->>`), `jsonPath` (`#>`) and `jsonPathText` (`#>>`) yield values usable in `select`, `orderBy`, `eq` and the like. Conditions: `jsonContains` (`@>`, a partial document), `jsonContainedBy` (`<@`), `jsonHasKey` (`?`), `jsonHasAnyKey` (`?|`), `jsonHasAllKeys` (`?&`). Keys are inlined as escaped literals, documents are bound as parameters. A `gin` index serves `@>` and `?`.

## Full-text search

Over a `searchVector()` column ([schema guide](schema.md#full-text-search)):

```ts
import { rank } from '@softistx/sql';

await db
	.select({ name: products.name, score: rank(products.search, 'chaise') })
	.from(products)
	.search(products.search, 'chaise'); // where matches(...) order by ts_rank(...) desc
```

`matches(col, text)` is `col @@ websearch_to_tsquery(language, text)`: user input (quoted phrases, `or`, `-excluded`) never raises a syntax error. `rank(col, text)` is `ts_rank(...)` as a number. The language and accent folding are those declared on the column. `.search(col, text, { rank: false })` skips the ordering.

## Aggregates

`count()`, `count(col)`, `countDistinct(col)` give `number` (`::int`); `sum(col)` and `avg(col)` give exact decimal text, `string | null` (`::numeric`); `min(col)` and `max(col)` give the column type or `null`. They work in `select`, `having` and `orderBy`.

```ts
import { count, gt, sum } from '@softistx/sql';

await db
	.select({ customerId: orders.customerId, orders: count(), revenue: sum(orders.total) })
	.from(orders)
	.groupBy(orders.customerId)
	.having(gt(count(), 5));
```

## Insert, update, delete

```ts
import { eq } from '@softistx/sql';

await db.insert(products).values({ organisationId, sku: 'A', name: 'Chair' }); // { count: 1 }
const rows = await db
	.insert(products)
	.values([
		{ organisationId, sku: 'B', name: 'Table' },
		{ organisationId, sku: 'C', name: 'Lamp' },
	])
	.returning();
await db.update(orders).set({ status: 'paid' }).where(eq(orders.id, orderId)).returning({ id: orders.id });
await db.delete(orderLines).where(eq(orderLines.orderId, orderId));
```

- Insert fills a column left out from its default: a TypeScript default (`uuidPrimaryKey()`, a static value) is bound as a parameter; a SQL default (`now()`) is left to the database. Many rows may carry different keys.
- `returning()` returns every column; `returning({ alias: table.col })` picks some. A returning statement is a builder like a select (`await`, `.all()`, `.first()`).
- `update` and `delete` **refuse to run without `where`**: a `UsageError` (`update without where would touch every row: add where(...) or everyRow()`). Call `.everyRow()` on the statement to say you mean every row. `.all()` always means "run and return the rows", on these two as well.
- jsonb columns are sent as `$n::text::jsonb` of `JSON.stringify(value)`: a string, a number or a boolean is stored as that JSON value, and a JSON-looking string such as `'{"a":1}'` stays a string. `null` is SQL `null`.
- A condition that reduces to `true` (an empty `and()`, `and(undefined)`, `notInArray(col, [])`) counts as no `where` on `update` and `delete`: it throws unless `.everyRow()` is called. An empty `or()` is `false`, which matches nothing.
- These builders write the columns you give them. Soft delete, actors, versions and tenant scope are the [repository](repositories.md)'s job.

### Upsert

```ts
import { excluded } from '@softistx/sql';

await db
	.insert(products)
	.values({ organisationId, sku: 'A', name: 'Chair' })
	.onConflictDoUpdate({
		target: [products.organisationId, products.sku],
		set: { name: excluded(products.name) },
	})
	.returning({ id: products.id });

await db.insert(products).values({ organisationId, sku: 'A', name: 'Chair' }).onConflictDoNothing([products.organisationId, products.sku]);
```

`excluded(col)` is the value proposed for insertion. `onConflictDoUpdate` also takes `where`.

## CTEs

`cte(name, select)` names a select with picked columns and returns a table to use in `from`, `innerJoin` or `leftJoin`. Its columns are typed from the select, and the `with` clause is added to the statement that uses it. `.with(cte)` attaches one read only through raw SQL or a subquery (select, insert, update and delete have it).

```ts
import { cte, gt } from '@softistx/sql';

const big = cte('big', db.select({ id: orders.id, total: orders.total }).from(orders).where(gt(orders.total, '100')));
await db.select({ id: big.id }).from(big);
```

## Raw SQL

```ts
const minTotal = '100';
const rows = await db.sql<{ id: string; n: number }>`
	select ${orders.id} as id, count(*)::int as n
	from ${orders}
	where ${orders.total} > ${minTotal}
	group by ${orders.id}`;
```

- A plain value becomes a parameter (`$1`…); arrays are bound as arrays, plain objects as JSON text.
- `${orders.total}` is the quoted `"orders"."total"`; `${orders}` is the quoted table name, as the schema names it.
- Another `sql` fragment, a condition or an aggregate nests, sharing the parameter numbering. A fragment is also accepted as a `where` condition.
- `db.sql.param(column, value)` binds a value typed by a column: `db.sql.param(orders.total, '5')` accepts a string only.
- `db.sql.join(fragments, ' and ')` joins fragments.
- `db.sql.raw(text)` inlines trusted text and **never** takes user input.
- The row type is declared (`db.sql<Row>`), not checked: raw rows are not reshaped or validated.
- A fragment built outside a db or transaction cannot run: `This SQL fragment is not bound to a db: write it with db.sql or tx.sql.`

## Row validation

Outside production (`NODE_ENV !== 'production'`) every row a builder query returns is validated against the Zod schema derived from its tables (picked columns, aggregates, left-joined nullability included). A mismatch throws `RowValidationError` (`index`, `issues`).

```ts
import { createDb, setRowValidation } from '@softistx/sql';

const strict = createDb({ url: process.env['DATABASE_URL'] ?? '', validate: true }); // for one db
setRowValidation(false); // for the process
await strict.select().from(orders).all({ validate: false }); // for one call
```

## Types

`query.resultType` is the row type (`typeof q.resultType`); `Row`, `Insert`, `Update`, `Picked` and `Fields` are exported. No public type uses `any`.
