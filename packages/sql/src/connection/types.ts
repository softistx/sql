import type { SchemaShape } from '../query/identity';
import type { Instrument } from './instrument';
import type { Operations } from './operations';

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
	/** Sets `app.tenant` for the transaction (set_config, local), before the function runs. */
	readonly tenant?: string;
}

/** Runs parametrised SQL. `$1`, `$2`... in `text` are bound from `params`. */
export interface Executor {
	query<T = Record<string, unknown>>(
		text: string,
		params?: readonly unknown[],
	): Promise<T[]>;
}

/** A transaction: every operation of the db, on this connection, plus `setLocal` and savepoints. */
export interface Tx<S extends SchemaShape = SchemaShape> extends Operations<S> {
	/** `SET LOCAL`, for this transaction only, name and value both bound (set_config). */
	setLocal(name: string, value: string | number | boolean): Promise<void>;
	/** A nested transaction: a savepoint. Its failure rolls back to it and leaves this one alive. */
	transaction<T>(fn: (tx: Tx<S>) => Promise<T>): Promise<T>;
}

/** The pool: every operation, on its own connections, plus transactions. `S` is the schema object. */
export interface Db<S extends SchemaShape = SchemaShape> extends Operations<S> {
	transaction<T>(
		fn: (tx: Tx<S>) => Promise<T>,
		options?: TransactionOptions,
	): Promise<T>;
	close(): Promise<void>;
}

export interface DbOptions<S extends SchemaShape = SchemaShape> {
	/** The schema module (`import * as schema`): its tables are named by their keys. */
	readonly schema?: S;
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
	/** Overrides the row validation default (on outside production) for this db. */
	readonly validate?: boolean;
}
