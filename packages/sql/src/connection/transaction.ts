import { AsyncLocalStorage } from 'node:async_hooks';
import { isRetryable, mapError, UsageError } from '../errors';
import type { SchemaShape } from '../query/identity';
import { bindTenant, type TenantTx, TxTenant } from '../repository/tenant';
import type { SchemaNames } from '../schema';
import { TENANT_SETTING } from '../tenant-setting';
import {
	type Instrument,
	instrumentedQuery,
	instrumentedTransaction,
} from './instrument';
import { makeOperations } from './operations';
import type { IsolationLevel, RetryOptions, Tx } from './types';

/** The part of a Bun.SQL (or transaction) handle this package uses. */
export interface RawHandle {
	unsafe(text: string, params?: unknown[]): PromiseLike<unknown>;
}

export async function run<T>(
	handle: RawHandle,
	text: string,
	params: readonly unknown[] = [],
): Promise<T[]> {
	try {
		return (await handle.unsafe(text, [...params])) as T[];
	} catch (error) {
		throw mapError(error);
	}
}

/** What every transaction of one db shares. */
export interface TxContext {
	readonly names: SchemaNames;
	readonly instrument?: Instrument | undefined;
	readonly validate?: boolean | undefined;
}

/**
 * `tenant` is the state of the transaction this handle belongs to (a savepoint
 * handle shares its parent's); a top-level handle makes its own, from the
 * `initial` tenant `db.transaction` set, if any.
 */
export function makeTx<S extends SchemaShape>(
	handle: RawHandle,
	context: TxContext,
	depth = 0,
	tenant?: TxTenant,
	initialTenant?: string,
): Tx<S> {
	let savepoints = 0;
	// Savepoints of one connection run one at a time: two interleaved would
	// release or roll back each other. Plain statements are not queued: one run
	// in parallel with a savepoint runs inside it (PostgreSQL has one statement
	// stream per connection). The inner Tx has its own queue, so a savepoint
	// opened from inside a savepoint callback does not wait on this one (using
	// the outer handle there would).
	let queue: Promise<unknown> = Promise.resolve();
	// Marks the async context of the savepoint this queue is running: a call to
	// the same queue from inside it would wait for itself, so it is refused.
	const running = new AsyncLocalStorage<true>();
	const enqueue = <V>(unit: () => Promise<V>): Promise<V> => {
		if (running.getStore() === true)
			return Promise.reject(
				new UsageError(
					'A transaction was opened on a transaction handle from inside its own savepoint callback, which would wait for itself: use the handle the savepoint callback receives.',
				),
			);
		const result = queue.then(() => running.run(true, unit));
		queue = result.catch(() => undefined);
		return result;
	};
	const { names, instrument, validate } = context;
	const executor = {
		query: <T = Record<string, unknown>>(
			text: string,
			params: readonly unknown[] = [],
		) =>
			instrumentedQuery(instrument, { text, params, inTransaction: true }, () =>
				run<T>(handle, text, params),
			),
	};
	const { state, setLocal } = tenantState(
		handle,
		executor.query,
		tenant,
		initialTenant,
	);
	const tx: Tx<S> = {
		...makeOperations<S>({ executor, names, validate }, names, () => tx),
		setLocal,
		transaction(fn) {
			return enqueue(() => {
				const name = `sp_${depth + 1}_${++savepoints}`;
				return instrumentedTransaction(
					instrument,
					{ kind: 'savepoint', attempt: 1 },
					async () => {
						await run(handle, `savepoint ${name}`);
						try {
							const result = await fn(
								makeTx<S>(handle, context, depth + 1, state),
							);
							await run(handle, `release savepoint ${name}`);
							return result;
						} catch (error) {
							await run(handle, `rollback to savepoint ${name}`).catch(
								() => undefined,
							);
							// The rollback may have undone the tenant this savepoint set.
							state.invalidate();
							throw mapError(error);
						}
					},
				);
			});
		},
	};
	return bindTenant(tx, state);
}

/**
 * The tenant state of a transaction and its `setLocal`. Only `setLocal` and the
 * `{ tenant }` option change `app.tenant`; raw SQL that does is not seen. The
 * cache is cleared before and after the write, whatever the name's case.
 */
function tenantState(
	handle: RawHandle,
	query: TenantTx['query'],
	tenant: TxTenant | undefined,
	initialTenant: string | undefined,
) {
	const setConfig = async (name: string, value: string | number | boolean) => {
		await run(handle, 'select set_config($1, $2, true)', [name, String(value)]);
	};
	const state =
		tenant ?? new TxTenant({ query, setLocal: setConfig }, initialTenant);
	const setLocal = async (name: string, value: string | number | boolean) => {
		const tenantName = name.toLowerCase() === TENANT_SETTING.toLowerCase();
		if (tenantName) state.invalidate();
		try {
			await setConfig(name, value);
		} finally {
			if (tenantName) state.invalidate();
		}
	};
	return { state, setLocal };
}

const ISOLATION_LEVELS: readonly string[] = [
	'read committed',
	'repeatable read',
	'serializable',
];

export async function setIsolation(
	handle: RawHandle,
	level: IsolationLevel,
): Promise<void> {
	if (!ISOLATION_LEVELS.includes(level))
		throw new UsageError(
			`Unknown isolation level "${String(level)}": use ${ISOLATION_LEVELS.join(', ')}`,
		);
	await run(handle, `set transaction isolation level ${level}`);
}

export interface ResolvedRetry {
	attempts: number;
	baseDelayMs: number;
	maxDelayMs: number;
}

export function resolveRetry(
	retry: boolean | RetryOptions | undefined,
): ResolvedRetry | undefined {
	if (retry === undefined || retry === false) return undefined;
	const options = retry === true ? {} : retry;
	return {
		attempts: Math.max(1, options.attempts ?? 3),
		baseDelayMs: options.baseDelayMs ?? 20,
		maxDelayMs: options.maxDelayMs ?? 500,
	};
}

/** Full jitter: a random delay below base * 2^(attempt-1), capped. */
export function backoffDelay(retry: ResolvedRetry, attempt: number): number {
	const ceiling = Math.min(
		retry.maxDelayMs,
		retry.baseDelayMs * 2 ** (attempt - 1),
	);
	return Math.floor(Math.random() * ceiling);
}

export async function withRetry<T>(
	retry: ResolvedRetry | undefined,
	attemptFn: (attempt: number) => Promise<T>,
): Promise<T> {
	const attempts = retry?.attempts ?? 1;
	for (let attempt = 1; ; attempt++) {
		try {
			return await attemptFn(attempt);
		} catch (raw) {
			const error = mapError(raw);
			if (retry === undefined || attempt >= attempts || !isRetryable(error))
				throw error;
			await Bun.sleep(backoffDelay(retry, attempt));
		}
	}
}
