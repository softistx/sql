---
'@softistx/sql': minor
---

A `one` relation is typed `Row` instead of `Row | null` when its foreign key column is `notNull()`, `to` is the target's primary key and the target has no soft delete. The reverse direction, a nullable foreign key and a soft-delete target stay `Row | null`. Type-level only.
