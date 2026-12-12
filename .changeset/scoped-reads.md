---
'@softistx/sql': minor
---

Add `db.scoped(tenantId)` and `tx.scoped(tenantId)`, returning `find`, `findFirst` and `loader` that filter the tenant column of the root table and of every related tenant table in code, and run in a transaction that sets `app.tenant` so row-level security passes with no manual `setLocal`. Plain `db.find` stays for code that relies on row-level security alone.
