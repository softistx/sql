---
'@softistx/sql': minor
---

Add repositories: table options `tenant`, `softDelete`, `actors` and `version` (the columns they need are added to the row types), `repository(db, table)` with `scoped(tenantId, actor)` and `unscoped()`, `findById`, `findOne`, `find`, `insert`, `insertMany`, `update` (optimistic `expectedVersion`), `softDelete` with cascade, `restore`, `hardDelete`, and `connection` for opaque cursor pagination that is stable over ties. Migrations emit row level security for a `tenant` table (enable, force, a policy on `app.tenant`), and PostgreSQL's 42501 maps to `RowSecurityError`. Add `VersionConflictError`, `ScopeError` and `InvalidCursorError`.
