import type { z } from 'zod';
import { SqlError, type SqlErrorCode } from './base';

/** The package was used wrongly: the message says what to change. */
export class UsageError extends SqlError {
	constructor(message: string) {
		super(message, 'invalid-usage');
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
	constructor(
		readonly index: number,
		readonly issues: readonly z.core.$ZodIssue[],
	) {
		super(
			`Row ${index} does not match its schema: ${issues
				.map((i) => `${i.path.join('.') || '(row)'}: ${i.message}`)
				.join('; ')}`,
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
