---
'@softistx/sql': minor
---

Add JSONB path operators (`jsonGet`, `jsonText`, `jsonPath`, `jsonPathText`, `jsonContains`, `jsonContainedBy`, `jsonHasKey`, `jsonHasAnyKey`, `jsonHasAllKeys`) typed by the column's Zod schema, `index(...).using('gin')`, and full-text search: a `searchVector()` generated `tsvector` column (weights, language, `unaccent`) that the migration diff emits with its GIN index and the `unaccent` wrapper, `matches()`, `rank()` and `select().search()` over `websearch_to_tsquery` and `ts_rank`.
