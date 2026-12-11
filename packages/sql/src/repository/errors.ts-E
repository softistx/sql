/** A repository was used without the scope its table needs, or against it. */
export class ScopeError extends Error {
	readonly code = 'scope-required';
	constructor(message: string) {
		super(message);
		this.name = 'ScopeError';
	}
}

/** A connection cursor that this connection did not issue (garbled, or for other order columns). */
export class InvalidCursorError extends Error {
	readonly code = 'invalid-cursor';
	constructor(message = 'The cursor is not valid for this connection') {
		super(message);
		this.name = 'InvalidCursorError';
	}
}
