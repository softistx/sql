# Query guide

> The guides are being rewritten for the db-first API (`db.select`, `db.find`, tables named by their schema export; #13). Where an example here still shows `.run(executor)`, a table name argument or `relational`, read the README.

A typed, SQL-shaped query builder and typed raw SQL, both on the schema's tables. Every statement compiles to `{ text, params }` with `$n` placeholders: a value is never written into the text. Results come back in camelCase.

```ts
import { and, eq, gt, select } from '@softistx/sql';

const q = select({ id: orders.id, total: orders.total })
	.from(orders)
	.where(and(eq(orders.status, 'paid'), gt(orders.total, '10')))
	.orderBy(orders.createdAt, 'desc')
	.limit(20);

q.toSQL(); // { text: 'select … where (("orders"."status" = $1) and …) … limit $3', params: ['paid', '10', 20] }
const rows = await q.run(executor); // { id: string; total: string }[]
```

## Running: the `Executor`

A query runs on any `Executor`, the one-method interface of the connection layer: a `Db`, a transaction handle (`tx`) or a test double.

```ts
interface Executor {
	query<T>(text: string, params?: readonly unknown[]): Promise<T[]>;
}
```

- `query.run(executor, options?)` returns every row; `query.first(...)` the first or `undefined`.
- A mutation without `.returning()` has `run(executor)` returning `{ count }` (the driver's affected-row count when the executor reports one, else the number of rows returned).
- `query.toSQL()` compiles without running.

## Select

```ts
select().from(orders); // every column, flat: Row<typeof orders>[]
select({ id: orders.id, n: count() }).from(orders); // named columns and aggregates
```

- `where(condition)` (several calls are joined with `and`), `groupBy(...cols)`, `having(condition)`, `orderBy(colOrAggregate, 'asc' | 'desc')`, `limit(n)`, `offset(n)`, `distinct()`.
- `innerJoin(table, on)` and `leftJoin(table, on)`. Columns of a left-joined table are typed `| null`.
- **Select all with joins** returns one nested object per table, keyed by the **TypeScript** table name (`orderLines`, not `order_lines`). A left-joined table whose columns are all null becomes `null`:

```ts
const rows = await select()
	.from(orders)
	.innerJoin(orderLines, eq(orderLines.orderId, orders.id))
	.leftJoin(customers, eq(orders.customerId, customers.id))
	.run(executor);
rows[0].orders.number; rows[0].orderLines.label; rows[0].customers?.name;
```

A table can be joined once per query (no table aliases yet).

## Conditions

`eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `between(col, low, high)`, `like`, `ilike`, `isNull`, `isNotNull`, `inArray(col, values | subquery)`, `notInArray`, `exists(subquery)`, and `and(...)`, `or(...)`, `not(c)`. `and` and `or` skip `undefined` entries, so optional filters read naturally: `and(eq(a, 1), maybe ? eq(b, 2) : undefined)`. `eq(col, null)` is `is null`. The right side is typed by the left column and may be another column.

## JSONB paths

Over a `jsonb(schema)` column, keys are checked against the schema and results are typed:

```ts
select({
  city: jsonPath(users.profile, ['address', 'city']), // #>  : string | null
  plan: jsonGet(users.profile, 'plan'),                // ->  : 'free' | 'pro' | null
  planText: jsonText(users.profile, 'plan'),           // ->> : string | null
}).from(users).where(jsonContains(users.profile, { plan: 'pro' })); // @>
```

`jsonGet` (`->`), `jsonText` (`->>`), `jsonPath` (`#>`, two or three keys) and `jsonPathText` (`#>>`) yield values usable in `select`, `orderBy`, `eq` and the like. Conditions: `jsonContains` (`@>`, a partial document), `jsonContainedBy` (`<@`), `jsonHasKey` (`?`), `jsonHasAnyKey` (`?|`), `jsonHasAllKeys` (`?&`). Keys are inlined as escaped literals, documents are bound as parameters. A `gin` index serves `@>` and `?`.

## Full-text search

Over a `searchVector()` column ([schema guide](./schema.md#full-text-search)):

```ts
select({ title: articles.title, score: rank(articles.search, text) })
  .from(articles)
  .search(articles.search, text); // where matches(...) order by ts_rank(...) desc
```

`matches(col, text)` is `col @@ websearch_to_tsquery(language, text)`: user input (quoted phrases, `or`, `-excluded`) never raises a syntax error. `rank(col, text)` is `ts_rank(...)` as a number. The language and accent folding are those declared on the column. `.search(col, text, { rank: false })` skips the ordering.

## Aggregates

`count()`, `count(col)`, `countDistinct(col)` give `number` (`::int`); `sum(col)` and `avg(col)` give exact decimal text, `string | null` (`::numeric`); `min(col)` and `max(col)` give the column type or `null`. They work in `select`, `having` and `orderBy`.

## Insert, update, delete

```ts
await insert(customers).values({ name: 'Ada' }).run(executor); // { count: 1 }
const [row] = await insert(customers).values([{ name: 'a' }, { name: 'b' }]).returning().run(executor);
await update(orders).set({ status: 'paid' }).where(eq(orders.id, id)).returning({ id: orders.id }).run(executor);
await deleteFrom(orderLines).where(eq(orderLines.orderId, id)).run(executor);
```

- Insert fills a column left out from its default: a TypeScript default (`uuidPrimaryKey()`, a static value) is bound as a parameter; a SQL default (`now()`) is left to the database (`default`). Many rows may carry different keys.
- `returning()` returns every column (camelCase); `returning({ alias: table.col })` picks some. A returning statement has `run` and `first` like a select.
- `update` and `deleteFrom` **refuse to run without `where`**. Call `.all()` to say you mean every row.
- jsonb columns are sent as `$n::jsonb`.

### Upsert

```ts
insert(customers)
	.values({ name: 'Ada', email })
	.onConflictDoUpdate({ target: [customers.email], set: { name: excluded(customers.name) } })
	.returning();
insert(customers).values({ name: 'Ada' }).onConflictDoNothing([customers.email]);
```

`excluded(col)` is the value proposed for insertion. `onConflictDoUpdate` also takes `where`.

## CTEs

`cte(name, select)` names a select with picked columns and returns a table to use in `from`, `innerJoin` or `leftJoin`. Its columns are typed from the select, and the `with` clause is added to the statement that uses it. `.with(cte)` attaches one read only through raw SQL or a subquery (select, insert, update and delete have it).

```ts
const big = cte('big', select({ id: orders.id, total: orders.total }).from(orders).where(gt(orders.total, '100')));
await select({ id: big.id }).from(big).run(executor);
```

## Raw SQL

```ts
import { sql } from '@softistx/sql';

const rows = await sql<{ id: string; n: number }>`
	select ${orders.id} as id, count(*)::int as n
	from ${orders}
	where ${orders.total} > ${minTotal}
	group by ${orders.id}`.run(executor);
```

- A plain value becomes a parameter (`$1`…); arrays are bound as arrays, plain objects as JSON text.
- `${orders.total}` is the quoted `"orders"."total"`; `${orders}` is the quoted table name. Both follow `.name()` and `dbName` overrides.
- Another `sql` fragment, a condition or an aggregate nests, sharing the parameter numbering. A fragment is also accepted as a `where` condition.
- `sql.param(column, value)` binds a value typed by a column: `sql.param(orders.total, '5')` accepts a string only.
- `sql.join(fragments, ' and ')` joins fragments.
- `sql.raw(text)` inlines trusted text and **never** takes user input.
- The row type is declared, not checked (`sql<Row>`); raw rows are not reshaped or validated.

## Row validation

In dev and test (`NODE_ENV !== 'production'`) every row a builder query returns is validated against the Zod schema derived from its tables (picked columns, aggregates, left-joined nullability included). A mismatch throws `RowValidationError` (`index`, `issues`). Override per call with `run(executor, { validate })` or for the process with `setRowValidation(true | false | undefined)`.

## Types

`query.resultType` is the row type (`typeof q.resultType`); `Picked`, `NameOf`, `Fields`, `SetValues` are exported. No public type uses `any`.
