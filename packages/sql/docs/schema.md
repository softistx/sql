# Schema guide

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
- `.default(x)`: a static value, a function run in TypeScript (`uuidv7`), or `sqlExpr('now()')` evaluated by the database. `now()` is `sqlExpr('now()')`.
- `.references(() => other.id, { onDelete: 'cascade' })`: a foreign key; the target must have the same type. Actions: `cascade`, `restrict`, `set null`, `set default`, `no action`.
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

`unique(...)` and `index(...)` take one or more columns; `.filter(expr)` makes it partial; `.named('x')` names it.

## Inferred types

- `Row<T>`: every column; nullable ones are `| null`.
- `Insert<T>`: required keys are the not-null columns without a default; the others are optional.
- `Update<T>`: every column optional, primary key excluded.

## Derived Zod

`selectSchema(t)`, `insertSchema(t)` and `updateSchema(t)` return `z.ZodType<Row<T>>`, `<Insert<T>>` and `<Update<T>>`. Unknown keys are stripped. `integer()` validates as int32, `numeric()` against a decimal pattern.

## Type-check budget

The workspace's `bun run typecheck` fails when `bun check` takes longer than 2 s (`TYPECHECK_BUDGET_MS`), which catches a type that falls off the compiler's cliff.
