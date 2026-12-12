# Testing against PostgreSQL

> The guides are being rewritten for the db-first API (`db.select`, `db.find`, tables named by their schema export; #13). Where an example here still shows `.run(executor)`, a table name argument or `relational`, read the README.

`@softistx/sql/testing` gives each spec file its own ephemeral database, cloned from a template that is built once. Nothing is mocked: specs run the real driver, the real constraints and the real row validation.

```ts
import { describe, expect, test } from 'bun:test';
import { createTestDatabases } from '@softistx/sql/testing';
import { insert, select } from '@softistx/sql';
import { orders } from './schema';

const dbs = await createTestDatabases({
	migrations: './migrations', // or: schema: [orders, ...]
	setup: async (db) => { await db.query('insert into plans (id) values (1)'); },
});

describe.skipIf(!dbs.available)('orders', () => {
	const t = dbs.useTestDb(); // beforeAll creates the database, afterAll drops it

	test('inserts', async () => {
		await insert(orders).values({ number: 'A1' }).run(t.db);
		expect(await select().from(orders).run(t.db)).toHaveLength(1);
	});
});
```

## How it works

1. `createTestDatabases` probes the server. When it is unreachable, `available` is `false` and a message says how to start one (`[skip] ...`); `describe.skipIf(!dbs.available)` skips the suite.
2. The template is `sql_tpl_<hash>`. The hash covers the migration files (ids and checksums), the schema DDL, the `setup` function's source and the harness version, so a changed migration builds a new template and an unchanged one is reused by every run and every spec file.
3. The template is built under an advisory lock, in a `_build` database that is renamed at the end: parallel spec files wait for each other, and a crashed build never leaves a half template. It is `migrate()` of the `migrations` directory, then the DDL of `schema` (the snapshot diff from nothing, the same SQL a first migration would hold), then `setup(db)`.
4. `useTestDb()` clones the template with `CREATE DATABASE sql_t_<random> TEMPLATE ...` (clones are serialised by the same lock, since PostgreSQL needs the template idle) and returns a handle: `db` (a `Db`), `name`, `url`. The database is dropped with `WITH (FORCE)` in `afterAll`.

`create()` does the same outside the hooks and returns `{ db, name, url, drop() }`, for a spec that needs several databases. `ensureTemplate()` builds the template early.

## Options

| Option | Meaning |
| --- | --- |
| `url` | Server URL. Default: `SQL_TEST_URL`, else `postgres://postgres:postgres@localhost:54329/postgres` (what `bun run db:up` starts). |
| `migrations` | Directory applied with `migrate()`. |
| `schema` | Tables built from their snapshot DDL, after the migrations. |
| `setup` | Seeds the template; every clone starts with that data. |
| `max` | Pool size of each `Db`. Default 4. |

The role needs `CREATEDB`. Databases left by a killed run are named `sql_t_*` and `sql_tpl_*` and are safe to drop.

`requireDatabase(label)`, `databaseReachable()` and `testUrl` are exported too, for specs that manage their own tables.

## Decoding facts the specs rely on

- `bigint` columns decode to `BigInt` (`createDb` turns on Bun.SQL's `bigint` option), matching the derived `z.bigint()`.
- `numeric` decodes to a string, matching the derived Zod regex, so no precision is lost.
- A JSON value is bound to a `jsonb` column as is, never pre-stringified, and decodes to an object.
- A mutation without `returning` reports `run()` -> `{ count }` from the driver's affected-row count.
