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

export const orders = table(
	'orders',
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

MIT
