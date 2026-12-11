---
'@softistx/sql': minor
---

Add relations: `relations(table, ({ one, many }) => …)` declared beside the schema (to-one, inverse to-many, many-to-many through a join table), `relational(db, defineRelations(…))` with `find` and `findFirst` that read a table and its nested `with` tree in one statement (correlated subqueries and `jsonb_agg`, table aliases, exact result types, unknown relation names rejected at every depth), and `createLoader` for per-request, tenant-aware batched lookups.
