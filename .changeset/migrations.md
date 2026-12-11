---
'@softistx/sql': minor
---

Add migrations under `@softistx/sql/migrate` and the `sql` command: `migrate:generate` diffs the schema against a committed snapshot and writes a dated, reviewable SQL file (destructive steps commented out with a `-- REVIEW:` marker unless `--allow-destructive`, renames only through `--rename`), `migrate:check` fails when the schema and the snapshot drift, and `migrate:run` applies the files once under a `pg_advisory_lock`, each in its own transaction, checksummed in `_sql_migrations` and append-only. TypeScript data migrations (`<ts>_<name>.ts` exporting `up(tx)`) share the same ordered queue.
