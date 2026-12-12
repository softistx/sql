# Schema guide

> The guides are being rewritten for the db-first API (`db.select`, `db.find`, tables named by their schema export; #13). Where an example here still shows `.run(executor)`, a table name argument or `relational`, read the README.

A schema is plain TypeScript. Types are inferred from it and Zod schemas derived from it; nothing is generated. `zod` (4.x) is a peer dependency.

## Columns

| Builder | TypeScript type | PostgreSQL |
|---|---|---|
| `uuid()` | `string` | `uuid` |
| `text()` | `string` | `text` |
| `integer()` | `number` | `integer` |
| `bigint()` | `bigint` | `bigint` |
| `numeric()` | `string` (exact, never a float) | `numeric` |
| `boolean()` | `boolean` | `boolean` |
| `timestamptz()` | `Date` | `timestamptz` |
| `enumeration([...] as const)` | the union of the values | `text` with a check |
| `jsonb(zodSchema)` or `jsonb<T>()` | the schema's output, or `T` | `jsonb` |

A column is nullable until `.notNull()`. Modifiers return a new column:

- `.notNull()`, `.primaryKey()` (implies not null), `.unique()`.
- `.default(x)`: a static value, a function run in TypeScript (`uuidv7`), or `sqlExpr('now()')` evaluated by the database. `now()` is the database's current time truncated to the millisecond (`date_trunc('milliseconds', now())`), as JavaScript dates hold it.
- `.references(() => other.id, { onDelete: 'cascade' })`: a foreign key; the target must have the same type. Actions: `cascade`, `restrict`, `set null`, `set default`, `no action`. A referencing column gets an index (`<table>_<column>_idx`) unless a declared index, a unique constraint or the primary key already starts with it; `{ index: false }` opts out.
- `.name('db_name')`: overrides the database name.

`uuidPrimaryKey()` is `uuid().primaryKey().default(uuidv7)`.

## Tables and names

```ts
const orderLines = table('orderLines', { id: uuidPrimaryKey(), unitPrice: numeric().notNull() });
```

TypeScript keys are camelCase; the database gets snake_case (`order_lines`, `unit_price`). Override a table with `{ dbName }` in the options, a column with `.name()`. Table metadata sits behind the `tableMeta` symbol (read it with `metaOf(table)`), so only columns complete on a table.

## Indexes

The third argument takes `indexes: (c) => [...]`, where `c` holds the column references:

```ts
{ indexes: (c) => [unique(c.organizationId, c.number), index(c.createdAt).filter(sqlExpr('deleted_at is null'))] }
```

`unique(...)` and `index(...)` take one or more columns; `.filter(expr)` makes it partial; `.named('x')` names it; `.using('gin')` picks the access method (`btree`, `hash`, `gin`, `gist`, `brin`).

## JSONB columns

`jsonb(zodSchema)` types the column by the schema's output: `Row`, `Insert` and `Update` carry it, and `selectSchema` and `insertSchema` validate the document. Index a document with `index(c.profile).using('gin')`. Path operators are in the [query guide](./query.md#jsonb-paths).

## Full-text search

`searchVector` declares a stored generated `tsvector` over text columns of the same table:

```ts
const articles = table('articles', {
  id: uuidPrimaryKey(),
  title: text().notNull(),
  body: text().notNull().default(''),
  search: searchVector({
    from: [{ column: 'title', weight: 'A' }, 'body'],
    language: 'french', // any text search configuration
    unaccent: true,     // fold accents when indexing and querying
  }),
});
```

The column is never written: it is left out of `Insert`, `Update` and their Zod schemas, and read as the vector's text. The migration diff emits `generated always as (...) stored` and a GIN index named `<table>_<column>_idx`. With `unaccent: true` it also emits `create extension if not exists unaccent` and an immutable wrapper `softistx_unaccent(text)`, because `unaccent` itself cannot appear in a generated column. Changing the sources, weights or language rebuilds the column (its values are recomputed). Query it with `search()`, `matches()` and `rank()` ([query guide](./query.md#full-text-search)).

## Inferred types

- `Row<T>`: every column; nullable ones are `| null`.
- `Insert<T>`: required keys are the not-null columns without a default; the others are optional.
- `Update<T>`: every column optional, primary key excluded.

## Derived Zod

`selectSchema(t)`, `insertSchema(t)` and `updateSchema(t)` return `z.ZodType<Row<T>>`, `<Insert<T>>` and `<Update<T>>`. Unknown keys are stripped. `integer()` validates as int32, `numeric()` against a decimal pattern.

## Type-check budget

The workspace's `bun run typecheck` fails when `bun check` takes longer than 2 s (`TYPECHECK_BUDGET_MS`), which catches a type that falls off the compiler's cliff.
