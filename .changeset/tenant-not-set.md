---
'@softistx/sql': minor
---

Row-level security policies now read the tenant through a generated helper, `softistx_sql_tenant()`, that raises the new `tenant-not-set` error (`TenantNotSetError`, SQLSTATE `TN001`) when `app.tenant` is null or empty, instead of silently returning no row. A snapshot written before the helper gets it, and re-created policies, at the next `migrate generate`.
