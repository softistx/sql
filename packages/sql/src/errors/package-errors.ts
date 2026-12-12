import type { z } from 'zod';
import { SqlError, type SqlErrorCode } from './base';

/** The package was used wrongly: the message says what to change. */
export class UsageError extends SqlError {
	declare readonly code: 'invalid-usage' | 'tenant-mismatch';

	constructor(
		message: string,
		code: 'invalid-usage' | 'tenant-mismatch' = 'invalid-usage',
	) {
		super(message, code);
	}
}

/** A repository was used without the scope its table needs, or against it. */
export class ScopeError extends SqlError {
	constructor(message: string) {
		super(message, 'scope-required');
	}
}

/** A connection cursor that this connection did not issue (garbled, or for other order columns). */
export class InvalidCursorError extends SqlError {
	constructor(message = 'The cursor is not valid for this connection') {
		super(message, 'invalid-cursor');
	}
}

/** A returned row did not match the schema derived from its tables. */
export class RowValidationError extends SqlError {
	/**
	 * `write` is set when the rows came back from an insert, update or delete:
	 * `committed` when the statement ran outside a transaction (it is done),
	 * `uncommitted` inside one (it is rolled back if the transaction fails).
	 */
	constructor(
		readonly index: number,
		readonly issues: readonly z.core.$ZodIssue[],
		readonly write?: 'committed' | 'uncommitted',
	) {
		super(
			`Row ${index} does not match its schema: ${issues
				.map((i) => `${i.path.join('.') || '(row)'}: ${i.message}`)
				.join('; ')}${
				write === 'committed'
					? '. The write was committed: only reading its result back failed'
					: write === 'uncommitted'
						? '. The write is applied in the current transaction and commits with it unless the transaction fails'
						: ''
			}`,
			'row-validation',
		);
	}
}

export type MigrationErrorCode = Extract<
	SqlErrorCode,
	| 'checksum-mismatch'
	| 'missing-file'
	| 'out-of-order'
	| 'duplicate-id'
	| 'migration-failed'
>;

/** A migration cannot be applied: a changed or missing file, a wrong order, or a failing step. */
export class MigrationError extends SqlError {
	declare readonly code: MigrationErrorCode;

	constructor(code: MigrationErrorCode, message: string, cause?: unknown) {
		super(message, code, cause);
	}
}
