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
	| 'database-error'
	| 'scope-required'
	| 'invalid-cursor'
	| 'invalid-usage'
	| 'tenant-mismatch'
	| 'row-validation'
	| 'checksum-mismatch'
	| 'missing-file'
	| 'out-of-order'
	| 'duplicate-id'
	| 'migration-failed';

/** Base of every error this package throws. `code` is stable; match it with `isSqlError`. */
export class SqlError extends Error {
	readonly code: SqlErrorCode;

	constructor(message: string, code: SqlErrorCode, cause?: unknown) {
		super(message, cause === undefined ? undefined : { cause });
		this.name = new.target.name;
		this.code = code;
	}
}
