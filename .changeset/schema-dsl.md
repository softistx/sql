---
'@softistx/sql': minor
---

Add the schema DSL: tables and columns declared in TypeScript (uuid with a TypeScript-generated UUIDv7, text, integer, bigint, numeric as a string, boolean, timestamptz, enum, typed jsonb), nullability, defaults, primary keys, unique and partial indexes and foreign keys, with snake_case database names derived from camelCase keys. `Row`, `Insert` and `Update` types are inferred, and `selectSchema`, `insertSchema` and `updateSchema` derive Zod 4 schemas. `zod` is a new peer dependency.
