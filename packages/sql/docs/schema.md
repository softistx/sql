# Schema guide

A schema is plain TypeScript. Row, insert and update types are inferred from it and Zod schemas are derived from it. Nothing is generated. `zod` (4.x) is a peer dependency.

```ts
import { enumeration, now, numeric, table, text, timestamptz, uuid, uuidPrimaryKey } from '@softistx/sql';

export const orders = table({
	id: uuidPrimaryKey(),
	number: text().notNull(),
	status: enumeration(['draft', 'paid'] as const).notNull().default('draft'),
	total: numeric().notNull().default('0'),
	createdAt: timestamptz().notNull().default(now()),
});
```

## Tables and names

`table(columns, options?)` has no name argument. A table is named by the key it is exported under from your schema module, in snake_case: `orders` is `"orders"`, `orderLines` is `"order_lines"`, and a column `unitPrice` is `unit_price`. `createDb({ schema })` reads those keys, so export every table from one module and pass `import * as schema`.

```ts
import { table, text, uuidPrimaryKey } from '@softistx/sql';

// Keeps the database name of an existing table.
export const legacyUsers = table({ id: uuidPrimaryKey(), email: text().notNull() }, { name: 'users' });
```

- `options.name` overrides the table name, `.name('db_name')` a column's.
- A table exported under two keys, or two tables resolving to the same name, throw when `createDb` or `loadSchema` reads the schema.
- Values of the module that are not tables or relation sets (helpers, types, Zod schemas) are ignored.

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
| `searchVector({ ... })` | `string`, never written | `tsvector` (generated) |

A column is nullable until `.notNull()`. Modifiers return a new column:

- `.notNull()`, `.primaryKey()` (implies not null), `.unique()`.
- `.default(x)`: a static value, a function run in TypeScript (`uuidv7`), or `sqlExpr('...')` evaluated by the database. `now()` is the database's current time truncated to the millisecond (`date_trunc('milliseconds', now())`), as JavaScript dates hold it.
- `.references(() => other.id, { onDelete: 'cascade' })`: a foreign key; the target must have the same type. Actions: `cascade`, `restrict`, `set null`, `set default`, `no action`.
- `.name('db_name')`: overrides the database name.

`uuidPrimaryKey()` is `uuid().primaryKey().default(uuidv7)`: a uuid v7 generated in TypeScript.

### Foreign keys are indexed

A referencing column gets an index named `<table>_<column>_idx` unless a declared index, a unique constraint or the primary key already starts with that column. Opt out with `{ index: false }`:

```ts
import { table, uuid, uuidPrimaryKey } from '@softistx/sql';
import { organisations } from './schema';

export const audits = table({
	id: uuidPrimaryKey(),
	organisationId: uuid().references(() => organisations.id, { onDelete: 'cascade' }).notNull(),
	// A write-heavy column nobody filters on: no automatic index.
	sourceId: uuid().references(() => organisations.id, { index: false }),
});
```

## Table options

| Option | Adds | Effect |
|---|---|---|
| `name` | nothing | the database table name |
| `indexes` | nothing | declared indexes, see below |
| `tenant: 'column'` | nothing (you declare the column) | row-level security and a tenant predicate on every scoped call |
| `softDelete: true` | `deletedAt`, `deletedBy` | repositories hide deleted rows; `softDelete` and `restore` |
| `timestamps: true` | `createdAt`, `updatedAt` | not null, default `now()`; `updatedAt` is stamped by every update |
| `actors: true` | `createdBy`, `updatedBy` and the timestamps | the actors come from the scope's actor |
| `version: true` | `version` integer, default 1 | bumped by every repository update |

The added columns are part of `Row`, `Insert` and `Update`. Declaring one yourself throws (`Column "version" of ... is added by a table option`).

```ts
import { table, text, uuid, uuidPrimaryKey } from '@softistx/sql';

export const projects = table(
	{ id: uuidPrimaryKey(), organisationId: uuid().notNull(), name: text().notNull() },
	{ tenant: 'organisationId', softDelete: true, actors: true, version: true },
);
```

## Indexes

`indexes: (c) => [...]` receives the column references, option columns included:

```ts
import { index, sqlExpr, table, text, timestamptz, unique, uuid, uuidPrimaryKey } from '@softistx/sql';

export const invoices = table(
	{
		id: uuidPrimaryKey(),
		organisationId: uuid().notNull(),
		number: text().notNull(),
		paidAt: timestamptz(),
	},
	{
		tenant: 'organisationId',
		softDelete: true,
		indexes: (c) => [
			unique(c.organisationId, c.number),
			index(c.paidAt).filter(sqlExpr('deleted_at is null')),
		],
	},
);
```

`unique(...)` and `index(...)` take one or more columns; `.filter(expr)` makes the index partial, `.named('x')` names it, `.using('gin')` picks the access method (`btree`, `hash`, `gin`, `gist`, `brin`).

## JSONB columns

`jsonb(zodSchema)` types the column by the schema's output. `Row`, `Insert` and `Update` carry it, and `selectSchema` and `insertSchema` validate the document. Index it with `index(c.profile).using('gin')`; path operators are in the [query guide](query.md#jsonb-paths).

A value is stored as the JSON it is: a string stays a string, a number stays a number. JS `null` in a nullable jsonb column is SQL `NULL` (the column's absence), not the JSON value `null`; to store the JSON `null` write it in SQL (`'null'::jsonb`). A bigint anywhere in the value throws a `UsageError`, since JSON has no bigint: convert it to a string or a number first.

```ts
import { index, jsonb, table, uuidPrimaryKey } from '@softistx/sql';
import { z } from 'zod';

const Profile = z.object({ plan: z.enum(['free', 'pro']), tags: z.array(z.string()) });

export const accounts = table(
	{ id: uuidPrimaryKey(), profile: jsonb(Profile).notNull() },
	{ indexes: (c) => [index(c.profile).using('gin')] },
);
```

## Full-text search

`searchVector` declares a stored generated `tsvector` over text columns of the same table:

```ts
import { searchVector, table, text, uuidPrimaryKey } from '@softistx/sql';

export const articles = table({
	id: uuidPrimaryKey(),
	title: text().notNull(),
	body: text().notNull().default(''),
	search: searchVector({
		from: [{ column: 'title', weight: 'A' }, 'body'],
		language: 'french', // any text search configuration
		unaccent: true, // fold accents when indexing and querying
	}),
});
```

The column is never written: it is left out of `Insert`, `Update` and their Zod schemas. The migration emits `generated always as (...) stored` and a GIN index named `<table>_<column>_idx`. With `unaccent: true` it also emits `create extension if not exists unaccent` and an immutable wrapper `softistx_unaccent(text)`, because `unaccent` itself cannot appear in a generated column. Changing the sources, weights or language rebuilds the column. Query it with `search()`, `matches()` and `rank()` ([query guide](query.md#full-text-search)).

## Inferred types

```ts
import type { Insert, Row, Update } from '@softistx/sql';

type OrderRow = Row<typeof orders>; // every column; nullable ones are `| null`
type NewOrder = Insert<typeof orders>; // required: not-null columns without a default
type OrderPatch = Update<typeof orders>; // every column optional, primary key excluded
```

## Derived Zod

```ts
import { insertSchema, selectSchema, updateSchema } from '@softistx/sql';

const parsed = insertSchema(customers).parse(input); // throws a ZodError listing each field
const row = selectSchema(customers).parse(input);
const patch = updateSchema(customers).parse(input);
```

`selectSchema(t)`, `insertSchema(t)` and `updateSchema(t)` return `z.ZodType<Row<T>>`, `<Insert<T>>` and `<Update<T>>`. Unknown keys are stripped. `integer()` validates as int32, `numeric()` against a decimal pattern.

## Known limit: tables are told apart by their columns

In types, a table is identified by its column map. Two tables declared with the very same columns share one identity, so relations and `with` clauses declared on one also type-check on the other. Give a table one more column (a `kind`, a tenant) or accept the shared typing. See [troubleshooting](troubleshooting.md#two-tables-with-identical-columns-share-their-relations).

## Type-check budget

The repository's `bun run typecheck` fails when `bun check` takes longer than 2 s in the package (`TYPECHECK_BUDGET_MS`), which catches a type that falls off the compiler's cliff.
