---
'@softistx/sql': patch
---

Migrations: a table rename now renames what is named after the table (primary key, uniques, checks, foreign keys, indexes and the tenant policy), so later migrations do not target objects that no longer exist. A rename the diff detects is marked `-- REVIEW: detected rename`. The runner refuses two files with the same id (`duplicate-id`), and `MigrationError` keeps its `cause`.
