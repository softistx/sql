---
'@softistx/sql': minor
---

One coded error family. Every error the package throws extends `SqlError` with a stable `code`: `ScopeError` (`scope-required`), `InvalidCursorError` (`invalid-cursor`), `RowValidationError` (`row-validation`) and `MigrationError` (`checksum-mismatch`, `missing-file`, `out-of-order`, `migration-failed`) join the database errors, and `isSqlError(error, code)` narrows to the class of its code (`isSqlError(e, 'version-conflict')` is a `VersionConflictError`). Misuse (a managed column in `update`, a missing `version` or `softDelete`, bad connection arguments, an unknown column or relation, `update` or `delete` without `where`, a missing queue for an outbox topic) throws `UsageError` (`invalid-usage`) instead of a plain `Error`. The "every row" opt-in of `update` and `delete` is now `.everyRow()`, so `.all()` always runs a statement and returns its rows. The migration code `failed` is now `migration-failed`. `typescript` is no longer a peer dependency.
