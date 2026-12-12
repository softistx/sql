---
'@softistx/sql': minor
---

Add the `timestamps` table option (`createdAt` and `updatedAt`, implied by `actors`), index every foreign key column automatically (`references(target, { index: false })` opts out), and make `now()` truncate to the millisecond.
