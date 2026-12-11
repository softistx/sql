import type { Instrument } from './instrument';

export type IsolationLevel =
	| 'read committed'
	| 'repeatable read'
	| 'serializable';

export interface RetryOptions {
	/** Total attempts, the first included. Default 3. */
	readonly attempts?: number;
	/** Base delay in ms; attempt n waits up to base * 2^(n-1), jittered. Default 20. */
	readonly baseDelayMs?: number;
	/** Upper bound of one delay in ms. Default 500. */
	readonly maxDelayMs?: number;
}

export interface TransactionOptions {
	readonly isolation?: IsolationLevel;
	/** Retry the whole transaction on 40001 and 40P01. `true` uses the defaults. Top level only. */
	readonly retry?: boolean | RetryOptions;
}

/** Runs parametrised SQL. `$1`, `$2`... in `text` are bound from `params`. */
export interface Executor {
	query<T = Record<string, unknown>>(
		text: string,
		params?: readonly unknown[],
	): Promise<T[]>;
}

export interface Tx extends Executor {
	/** `SET LOCAL`, for this transaction only, name and value both bound (set_config). */
	setLocal(name: string, value: string | number | boolean): Promise<void>;
	/** A nested transaction: a savepoint. Its failure rolls back to it and leaves this one alive. */
	transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export interface Db extends Executor {
	transaction<T>(
		fn: (tx: Tx) => Promise<T>,
		options?: TransactionOptions,
	): Promise<T>;
	close(): Promise<void>;
}

export interface DbOptions {
	readonly url?: string;
	readonly host?: string;
	readonly port?: number;
	readonly user?: string;
	readonly password?: string;
	readonly database?: string;
	/** Pool size (Bun.SQL `max`). */
	readonly max?: number;
	readonly idleTimeoutSeconds?: number;
	readonly connectionTimeoutSeconds?: number;
	readonly tls?: boolean;
	/** Wraps every query and transaction: tracing, timings. See `@softistx/sql/telemetry`. */
	readonly instrument?: Instrument;
}
