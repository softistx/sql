/** What an instrumented query is, as the hooks see it. */
export interface QueryInfo {
	readonly text: string;
	readonly params: readonly unknown[];
	/** Inside a transaction (or a savepoint). */
	readonly inTransaction: boolean;
}

export interface TransactionInfo {
	/** `transaction` for a top-level one, `savepoint` for a nested one. */
	readonly kind: 'transaction' | 'savepoint';
	readonly isolation?: string | undefined;
	/** 1 for the first attempt; above 1 when `retry` ran it again. */
	readonly attempt: number;
}

/**
 * Wraps the work: `next` runs the query or the transaction and the hook returns
 * its result, so an adapter can keep the work inside its own async context (a
 * tracing span, for instance). A hook must return what `next` returns and let
 * its errors through.
 */
export interface Instrument {
	query?<T>(info: QueryInfo, next: () => Promise<T[]>): Promise<T[]>;
	transaction?<T>(info: TransactionInfo, next: () => Promise<T>): Promise<T>;
}

export function instrumentedQuery<T>(
	instrument: Instrument | undefined,
	info: QueryInfo,
	next: () => Promise<T[]>,
): Promise<T[]> {
	return instrument?.query ? instrument.query(info, next) : next();
}

export function instrumentedTransaction<T>(
	instrument: Instrument | undefined,
	info: TransactionInfo,
	next: () => Promise<T>,
): Promise<T> {
	return instrument?.transaction ? instrument.transaction(info, next) : next();
}

/** Runs several instruments around the same work; the first is the outermost. */
export function composeInstruments(
	...instruments: readonly (Instrument | undefined)[]
): Instrument {
	const list = instruments.filter((i): i is Instrument => i !== undefined);
	return {
		query: (info, next) =>
			list.reduceRight(
				(inner, i) => () => instrumentedQuery(i, info, inner),
				next,
			)(),
		transaction: (info, next) =>
			list.reduceRight(
				(inner, i) => () => instrumentedTransaction(i, info, inner),
				next,
			)(),
	};
}

export interface SlowQuery {
	readonly text: string;
	readonly durationMs: number;
	readonly thresholdMs: number;
	readonly inTransaction: boolean;
	/** The error, when the slow query failed. */
	readonly error?: unknown;
}

export interface SlowQueryOptions {
	/** Queries at or above this duration (ms) are reported. Default 500. */
	readonly thresholdMs?: number;
	readonly log: (slow: SlowQuery) => void;
}

/** An instrument that reports queries slower than a threshold. Parameters are never passed to the logger. */
export function slowQueryLogger(options: SlowQueryOptions): Instrument {
	const thresholdMs = options.thresholdMs ?? 500;
	return {
		async query(info, next) {
			const start = performance.now();
			const report = (error?: unknown) => {
				const durationMs = performance.now() - start;
				if (durationMs < thresholdMs) return;
				try {
					options.log({
						text: info.text,
						durationMs,
						thresholdMs,
						inTransaction: info.inTransaction,
						...(error === undefined ? {} : { error }),
					});
				} catch {
					// a failing logger never breaks a query
				}
			};
			try {
				const rows = await next();
				report();
				return rows;
			} catch (error) {
				report(error ?? new Error('unknown'));
				throw error;
			}
		},
	};
}
