---
'@softistx/sql': patch
---

A repository `update` or `softDelete` on a table without a tenant now runs as one statement, with no transaction around it, so an update with an expected version costs about the same as raw SQL.
