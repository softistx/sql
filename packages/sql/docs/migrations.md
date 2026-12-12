# Migrations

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
softistx-sql migrate:generate --schema src/schema.ts --out db/migrations --name add_notes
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

A renamed **table** is detected on its own when exactly one table disappears
and exactly one appears with identical columns: the diff writes `alter table
… rename to …` and the CLI prints `Detected: …`. A renamed **column** looks like
a drop and an add, so say it:

```sh
softistx-sql migrate:generate ... --rename items.label=title   # column: table.old=new
softistx-sql migrate:generate ... --rename items=things        # table: old=new
```

A rename that matches nothing in the snapshot is an error.

A table rename also renames what is named after the table, so later diffs find
the objects under their new names: the primary key (`<old>_pkey`), uniques,
checks and foreign keys (`alter table … rename constraint`), indexes
(`alter index … rename to`) and the tenant policy (`<old>_tenant`,
`alter policy … rename to`). Only a name equal to the default derived from the
old table follows it (`<old>_email_key`, `<old>_label_idx`); a name you chose
with `.named()` is yours and stays, even when it starts with `<old>_`.

When the diff infers a table rename itself (one dropped and one created table
with the same columns), the generated file marks it
`-- REVIEW: detected rename, …`; check it is the rename you meant, or replace
it with `--rename`.

### Row level security

A table with the `tenant` option gets `enable` and `force row level security`,
a policy `<table>_tenant` and, once per database, the `softistx_sql_tenant()`
helper function (see [repositories](repositories.md#row-level-security)).
Removing the option drops the policy and disables RLS; the drop is written for
review.

## Check

```sh
softistx-sql migrate:check --schema src/schema.ts --out db/migrations
```

Exits 1 when the schema and the snapshot drift (a change with no migration).
Put it in the green bar.

## Run

```sh
softistx-sql migrate:run --url "$DATABASE_URL" --dir db/migrations
```

Meant as a one-shot service, started before the application. The runner:

0. lists the directory and refuses two files that share a timestamp id
   (`duplicate-id`, the message names both files);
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
import { checkMigrations, generateMigration, loadSchema, migrate } from '@softistx/sql/migrate';

const schema = await loadSchema('./src/schema.ts'); // the module's exported tables
await generateMigration({ schema, out: 'db/migrations', name: 'add_notes' });
const { drift } = await checkMigrations({ schema, out: 'db/migrations' }); // for a spec
await migrate({ url: process.env['DATABASE_URL'] ?? '', dir: 'db/migrations' });
```

## Limits

- No enum value reordering, no views and no triggers in the diff.
- The extensions it emits are `unaccent` (for search vectors) and the tenant helper function.
- A column type change emits `using "col"::type`; a conversion that needs more
  is edited by hand in the generated file before it is committed.
- One schema (`public` by default search path); no down migrations.
- A run that waits on the lock or stops on a mismatch: [troubleshooting](troubleshooting.md#migrations).
