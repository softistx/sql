/** Stable error codes. Never renamed; new ones are added. */
export type SqlErrorCode =
	| 'unique-violation'
	| 'foreign-key-violation'
	| 'not-null-violation'
	| 'check-violation'
	| 'serialization-failure'
	| 'deadlock-detected'
	| 'row-security-violation'
	| 'tenant-not-set'
	| 'version-conflict'
	| 'database-error';

export interface SqlErrorDetails {
	/** PostgreSQL SQLSTATE (23505, 40001, ...), when the server gave one. */
	readonly sqlState?: string | undefined;
	readonly constraint?: string | undefined;
	readonly table?: string | undefined;
	readonly column?: string | undefined;
	/** Columns of the violated key (unique and foreign key). */
	readonly columns?: readonly string[] | undefined;
	readonly detail?: string | undefined;
}

/** Base of every error this package raises for a database failure. */
export class DatabaseError extends Error implements SqlErrorDetails {
	readonly code: SqlErrorCode;
	readonly sqlState?: string | undefined;
	readonly constraint?: string | undefined;
	readonly table?: string | undefined;
	readonly column?: string | undefined;
	readonly columns?: readonly string[] | undefined;
	readonly detail?: string | undefined;

	constructor(
		message: string,
		details: SqlErrorDetails = {},
		options?: { cause?: unknown; code?: SqlErrorCode },
	) {
		super(
			message,
			options?.cause === undefined ? undefined : { cause: options.cause },
		);
		this.name = new.target.name;
		this.code = options?.code ?? 'database-error';
		this.sqlState = details.sqlState;
		this.constraint = details.constraint;
		this.table = details.table;
		this.column = details.column;
		this.columns = details.columns;
		this.detail = details.detail;
	}
}

export class UniqueViolationError extends DatabaseError {
	constructor(message: string, details: SqlErrorDetails, cause?: unknown) {
		super(message, details, { cause, code: 'unique-violation' });
	}
}

export class ForeignKeyViolationError extends DatabaseError {
	constructor(message: string, details: SqlErrorDetails, cause?: unknown) {
		super(message, details, { cause, code: 'foreign-key-violation' });
	}
}

export class NotNullViolationError extends DatabaseError {
	constructor(message: string, details: SqlErrorDetails, cause?: unknown) {
		super(message, details, { cause, code: 'not-null-violation' });
	}
}

export class CheckViolationError extends DatabaseError {
	constructor(message: string, details: SqlErrorDetails, cause?: unknown) {
		super(message, details, { cause, code: 'check-violation' });
	}
}

export class SerializationFailureError extends DatabaseError {
	constructor(message: string, details: SqlErrorDetails, cause?: unknown) {
		super(message, details, { cause, code: 'serialization-failure' });
	}
}

export class DeadlockError extends DatabaseError {
	constructor(message: string, details: SqlErrorDetails, cause?: unknown) {
		super(message, details, { cause, code: 'deadlock-detected' });
	}
}

/** The SQLSTATE the generated tenant helper raises when `app.tenant` is null or empty. */
export const TENANT_NOT_SET_SQLSTATE = 'TN001';

/** A tenant table was read or written with `app.tenant` unset: run it in `db.transaction(fn, { tenant })`. */
export class TenantNotSetError extends DatabaseError {
	constructor(message: string, details: SqlErrorDetails, cause?: unknown) {
		super(message, details, { cause, code: 'tenant-not-set' });
	}
}

/** A row-level security policy refused the statement (SQLSTATE 42501): another tenant's row, or no tenant set. */
export class RowSecurityError extends DatabaseError {
	constructor(message: string, details: SqlErrorDetails, cause?: unknown) {
		super(message, details, { cause, code: 'row-security-violation' });
	}
}

/** An update expected a version the row no longer has: someone else wrote first. */
export class VersionConflictError extends DatabaseError {
	constructor(
		table: string,
		readonly id: unknown,
		readonly expectedVersion: number,
		readonly actualVersion: number,
	) {
		super(
			`${table} ${String(id)} is at version ${actualVersion}, not ${expectedVersion}`,
			{ table },
			{ code: 'version-conflict' },
		);
	}
}

/** True when `error` is a mapped database error, optionally of one stable code. */
export function isSqlError(
	error: unknown,
	code?: SqlErrorCode,
): error is DatabaseError {
	return (
		error instanceof DatabaseError &&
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
