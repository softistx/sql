import { AsyncLocalStorage } from 'node:async_hooks';
import { isRetryable, mapError, UsageError } from '../errors';
import type { SchemaShape } from '../query/identity';
import { markNested } from '../repository/tenant';
import type { SchemaNames } from '../schema';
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

export function makeTx<S extends SchemaShape>(
	handle: RawHandle,
	context: TxContext,
	depth = 0,
): Tx<S> {
	let savepoints = 0;
	// Statements and savepoints of one connection run one at a time: two
	// savepoints interleaved would release or roll back each other, and a plain
	// statement beside a scoped one would see its `app.tenant`. The inner Tx has
	// its own queue, so code inside a savepoint that uses the inner handle does
	// not wait on this one (using the outer handle there would).
	let queue: Promise<unknown> = Promise.resolve();
	// Marks the async context of the unit this queue is running: a call to the
	// same queue from inside it would wait for itself, so it is refused.
	const running = new AsyncLocalStorage<true>();
	const enqueue = <V>(unit: () => Promise<V>): Promise<V> => {
		if (running.getStore() === true)
			return Promise.reject(
				new UsageError(
					'A statement or transaction was issued on a transaction handle from inside its own savepoint callback, which would wait for itself: use the handle the savepoint callback receives.',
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
			enqueue(() =>
				instrumentedQuery(
					instrument,
					{ text, params, inTransaction: true },
					() => run<T>(handle, text, params),
				),
			),
	};
	const tx: Tx<S> = {
		...makeOperations<S>({ executor, names, validate }, names, () => tx),
		async setLocal(name, value) {
			await enqueue(() =>
				run(handle, 'select set_config($1, $2, true)', [name, String(value)]),
			);
		},
		transaction(fn) {
			return enqueue(() => {
				const name = `sp_${depth + 1}_${++savepoints}`;
				return instrumentedTransaction(
					instrument,
					{ kind: 'savepoint', attempt: 1 },
					async () => {
						await run(handle, `savepoint ${name}`);
						try {
							const result = await fn(makeTx<S>(handle, context, depth + 1));
							await run(handle, `release savepoint ${name}`);
							return result;
						} catch (error) {
							await run(handle, `rollback to savepoint ${name}`).catch(
								() => undefined,
							);
							throw mapError(error);
						}
					},
				);
			});
		},
	};
	return markNested(tx);
}

/** The setting the tenant policies read (see `TENANT_SETTING` in the migrate subpath). */
export const TENANT_SETTING = 'app.tenant';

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
