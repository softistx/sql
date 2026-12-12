import type { SqlError, SqlErrorCode } from './base';
import { SqlError as SqlErrorClass } from './base';
import type {
	CheckViolationError,
	DatabaseError,
	DeadlockError,
	ForeignKeyViolationError,
	NotNullViolationError,
	RowSecurityError,
	SerializationFailureError,
	TenantNotSetError,
	UniqueViolationError,
	VersionConflictError,
} from './errors';
import type {
	InvalidCursorError,
	MigrationError,
	RowValidationError,
	ScopeError,
	UsageError,
} from './package-errors';

/** The class each stable code is thrown as. */
export interface SqlErrorMap {
	'unique-violation': UniqueViolationError;
	'foreign-key-violation': ForeignKeyViolationError;
	'not-null-violation': NotNullViolationError;
	'check-violation': CheckViolationError;
	'serialization-failure': SerializationFailureError;
	'deadlock-detected': DeadlockError;
	'row-security-violation': RowSecurityError;
	'tenant-not-set': TenantNotSetError;
	'version-conflict': VersionConflictError;
	'database-error': DatabaseError;
	'scope-required': ScopeError;
	'invalid-cursor': InvalidCursorError;
	'invalid-usage': UsageError;
	'tenant-mismatch': UsageError;
	'row-validation': RowValidationError;
	'checksum-mismatch': MigrationError;
	'missing-file': MigrationError;
	'out-of-order': MigrationError;
	'duplicate-id': MigrationError;
	'migration-failed': MigrationError;
}

/** True when `error` is one of this package's errors; with a code, narrows to that code's class. */
export function isSqlError(error: unknown): error is SqlError;
export function isSqlError<C extends SqlErrorCode>(
	error: unknown,
	code: C,
): error is SqlErrorMap[C];
export function isSqlError(error: unknown, code?: SqlErrorCode): boolean {
	return (
		error instanceof SqlErrorClass &&
		(code === undefined || error.code === code)
	);
}

/** True for the failures a retry of the whole transaction can cure. */
export function isRetryable(error: unknown): boolean {
	return (
		isSqlError(error, 'serialization-failure') ||
		isSqlError(error, 'deadlock-detected')
	);
}
