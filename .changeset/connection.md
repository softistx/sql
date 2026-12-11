---
'@softistx/sql': minor
---

Add `createDb` over Bun.SQL's pool with `db.query`, `db.transaction` (isolation level, nested calls as savepoints, optional bounded retry with jitter on serialization failures and deadlocks), `tx.setLocal` for `SET LOCAL`, and PostgreSQL errors mapped to typed errors with stable codes (`unique-violation`, `foreign-key-violation`, `not-null-violation`, `check-violation`, `serialization-failure`, `deadlock-detected`, `database-error`) with an `isSqlError` guard.
