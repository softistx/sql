---
'@softistx/sql': minor
---

Add the typed query builder: `select` (columns, aggregates, inner and left joins with nullable left columns, where, group by, having, order, limit, offset), `insert`, `update` and `deleteFrom` with `returning`, upserts (`onConflictDoNothing`, `onConflictDoUpdate`, `excluded`) and CTEs (`cte`). Every statement compiles to `{ text, params }` with `$n` parameters and runs on an `Executor` (`Bun.SQL` or a transaction). Add `sql<Row>` raw SQL with `${table.column}` and `${table}` identifier references and `sql.raw`, `sql.param`, `sql.join`. Rows returned by builder queries are validated against the derived Zod schema outside production.
