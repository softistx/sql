---
'@softistx/sql': minor
---

Table aliases in the query builder: `alias(table, 'buyer')` returns a typed reference for `from` and `join`, so a table can be joined twice or joined to itself. Its columns work in `where`, `select`, `groupBy` and `orderBy`, a left-joined alias is typed `| null` on its own, and rows are keyed by the alias name. Aliases are read-only: `insert`, `update`, `delete`, `find`, `loader`, `repository` and `relations` refuse them. A select now also refuses two references with the same name, which PostgreSQL already rejected.
