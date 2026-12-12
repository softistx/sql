# Migrations

> The guides are being rewritten for the db-first API (`db.select`, `db.find`, tables named by their schema export; #13). Where an example here still shows `.run(executor)`, a table name argument or `relational`, read the README.

Migrations are append-only, reviewed SQL. A diff is generated from the schema,
committed, read by a person, and applied by a runner under an advisory lock.
Nothing syncs a schema automatically.

```
db/migrations/
  snapshot.json                     the schema as the last migration left it
  20261211150405_initial.sql        generated, then reviewed
  20261212091500_backfill_slugs.ts  a data migration: export async function up(tx)
```

## Generate

```sh
sql migrate:generate --schema src/schema.ts --out db/migrations --name add_notes
```

`--schema` is a module whose exports are tables (every exported `table(...)`
is described). The command compares them with `<out>/snapshot.json`, writes
`<out>/<YYYYMMDDHHmmss>_<name>.sql` and updates the snapshot. With no
difference it writes nothing. The snapshot is deterministic JSON: tables
sorted by name, columns in declaration order. Commit both files.

What the diff covers: create and drop table, add, drop and alter column (type,
`not null`, default), primary keys, unique constraints, indexes (unique and
partial), foreign keys with their `on delete` and `on update` actions, and the
`check` constraint of an `enumeration` column. Constraint and index names are
derived (`<table>_<column>_fkey`, `_key`, `_idx`, `_check`, `_pkey`). A default
generated in TypeScript (`uuidPrimaryKey()`) is not a database default and is
not in the SQL.

The steps are ordered: renames, new tables, drops of changed constraints and
indexes, column changes, additions, foreign keys, and last the destructive
steps.

### Destructive steps

Dropping a table or a column, and narrowing a column type (anything but a move
to `text`, `integer` to `bigint` or `numeric`, `bigint` to `numeric`), are
written commented out under a marker:

```sql
-- REVIEW: drops column items.qty and its data. Uncomment to apply.
-- alter table "items" drop column "qty";
```

Pass `--allow-destructive` to write them live (the marker stays above them).
Other risky steps (`set not null`, a new `not null` column without a default)
are live but carry a `-- REVIEW:` line. The snapshot always follows the schema,
so a commented-out step is not reported again by `migrate:check`: delete or
uncomment it before merging.

### Renames

A rename is never guessed: a renamed column looks like a drop and an add.
Say it instead:

```sh
sql migrate:generate ... --rename items.label=title   # column: table.old=new
sql migrate:generate ... --rename items=things        # table: old=new
```

A rename that matches nothing in the snapshot is an error. Constraints and
indexes whose derived name changes with the rename are dropped and recreated.

## Check

```sh
sql migrate:check --schema src/schema.ts --out db/migrations
```

Exits 1 when the schema and the snapshot drift (a change with no migration).
Put it in the green bar.

## Run

```sh
sql migrate:run --url "$DATABASE_URL" --dir db/migrations
```

Meant as a one-shot service, started before the application. The runner:

1. opens one connection and takes `pg_advisory_lock` on a fixed key
   (`MIGRATION_LOCK_KEY`), so concurrent runners wait for each other;
2. creates `_sql_migrations` (`id`, `name`, `checksum` sha256, `applied_at`,
   `duration_ms`) when missing;
3. checks every applied migration: its file must exist and its checksum must
   match, else it stops (`checksum-mismatch`, `missing-file`). An applied file
   is never edited: add a new migration;
4. refuses a new file older than the last applied one (`out-of-order`);
5. applies the pending files in timestamp order, each in its own transaction
   with its row in `_sql_migrations`. A failure rolls that file back and stops
   the queue (`failed`).

### TypeScript data migrations

A `<timestamp>_<name>.ts` file in the same directory runs in the same queue,
inside its transaction:

```ts
import type { Tx } from '@softistx/sql';

export async function up(tx: Tx): Promise<void> {
	await tx.query("update notes set slug = lower(title) where slug is null");
}
```

Its checksum is the file's text, so editing it after it ran is refused too.

## From code

```ts
import { checkMigrations, generateMigration, migrate } from '@softistx/sql/migrate';

await generateMigration({ tables: [notes], out: 'db/migrations', name: 'add_notes' });
await migrate({ url: process.env.DATABASE_URL!, dir: 'db/migrations' });
```

## Limits

- No automatic rename detection, no enum value reordering, no views, triggers,
  row-level security in the diff yet; the only extension it emits is `unaccent`, for search vectors.
- A column type change emits `using "col"::type`; a conversion that needs more
  is edited by hand in the generated file before it is committed.
- One schema (`public` by default search path); no down migrations.
