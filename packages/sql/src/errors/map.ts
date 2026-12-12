import {
	CheckViolationError,
	DatabaseError,
	DeadlockError,
	ForeignKeyViolationError,
	NotNullViolationError,
	RowSecurityError,
	SerializationFailureError,
	type SqlErrorDetails,
	TENANT_NOT_SET_SQLSTATE,
	TenantNotSetError,
	UniqueViolationError,
} from './errors';

interface DriverError {
	message?: unknown;
	errno?: unknown;
	code?: unknown;
	constraint?: unknown;
	table?: unknown;
	column?: unknown;
	detail?: unknown;
}

const text = (value: unknown): string | undefined =>
	typeof value === 'string' && value !== '' ? value : undefined;

/** `Key (a, b)=(1, 2) already exists.` gives ['a', 'b']. */
export function keyColumns(
	detail: string | undefined,
): readonly string[] | undefined {
	const match = detail?.match(/^Key \((.+?)\)=\(/);
	if (match?.[1] === undefined) return undefined;
	return match[1].split(',').map((name) => name.trim().replace(/^"|"$/g, ''));
}

/**
 * Maps a driver error to a typed one by SQLSTATE. An error that is already
 * mapped, or does not come from the server, is returned unchanged.
 */
export function mapError(error: unknown): unknown {
	if (error instanceof DatabaseError) return error;
	if (typeof error !== 'object' || error === null) return error;
	const raw = error as DriverError;
	const sqlState = text(raw.errno);
	if (sqlState === undefined || !/^[0-9A-Z]{5}$/.test(sqlState)) return error;

	const detail = text(raw.detail);
	const details: SqlErrorDetails = {
		sqlState,
		constraint: text(raw.constraint),
		table: text(raw.table),
		column: text(raw.column),
		columns: keyColumns(detail),
		detail,
	};
	const message =
		typeof raw.message === 'string' ? raw.message : 'Database error';
	switch (sqlState) {
		case '23505':
			return new UniqueViolationError(message, details, error);
		case '23503':
			return new ForeignKeyViolationError(message, details, error);
		case '23502':
			return new NotNullViolationError(message, details, error);
		case '23514':
			return new CheckViolationError(message, details, error);
		case '42501':
			// 42501 is also "permission denied": only a policy refusal is a row-security error.
			if (/row-level security/i.test(message))
				return new RowSecurityError(message, details, error);
			return new DatabaseError(message, details, { cause: error });
		case TENANT_NOT_SET_SQLSTATE:
			return new TenantNotSetError(message, details, error);
		case '40001':
			return new SerializationFailureError(message, details, error);
		case '40P01':
			return new DeadlockError(message, details, error);
		default:
			return new DatabaseError(message, details, { cause: error });
	}
}
