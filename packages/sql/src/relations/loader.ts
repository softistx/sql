import { and, type Expr, eq, inArray } from '../query/expr';
import type { ColRef } from '../schema';

export interface LoaderScope<V = unknown> {
	/** The tenant column of the table. */
	readonly column: ColRef<unknown, string, V, boolean>;
	/** The tenant of this request, or a function that reads it when a lookup happens. */
	readonly value: V | (() => V);
}

export interface LoaderOptions<V = never> {
	readonly scope?: LoaderScope<V>;
}

export interface Loader<R, K> {
	/** The first row whose key matches, or `undefined`. Lookups of one tick share one statement. */
	load(key: K): Promise<R | undefined>;
	/** Every row whose key matches (a to-many lookup). */
	loadAll(key: K): Promise<R[]>;
	/** Forgets the cached lookups. */
	clear(): void;
}

const norm = (value: unknown): string => `${typeof value}:${String(value)}`;

interface Batch<R> {
	readonly scopeValue: unknown;
	readonly keys: Map<string, unknown>;
	readonly waiting: Map<string, ((rows: R[]) => void)[]>;
	readonly failures: ((error: unknown) => void)[];
}

/** Runs one batch: a single `key = any(...)` statement, its rows handed to the waiting lookups. */
async function runBatch<R, V, S>(
	fetch: (where: Expr) => Promise<unknown[]>,
	key: ColRef<unknown, string, V, boolean>,
	scope: LoaderScope<S> | undefined,
	batch: Batch<R>,
): Promise<void> {
	try {
		const keys = [...batch.keys.values()];
		let where = inArray(key as ColRef<unknown, string, unknown, boolean>, keys);
		if (scope)
			where = and(
				where,
				eq(
					scope.column as ColRef<unknown, string, unknown, boolean>,
					batch.scopeValue,
				),
			);
		const rows = (await fetch(where)) as R[];
		const grouped = new Map<string, R[]>();
		for (const row of rows) {
			const k = norm((row as Record<string, unknown>)[key.key]);
			grouped.set(k, [...(grouped.get(k) ?? []), row]);
		}
		for (const [k, resolvers] of batch.waiting) {
			for (const resolve of resolvers) resolve(grouped.get(k) ?? []);
		}
	} catch (error) {
		for (const fail of batch.failures) fail(error);
	}
}

/**
 * A per-request loader: lookups of the same tick are batched into one
 * `key = any($1)` statement and deduplicated. The tenant scope value is part of
 * the cache key and of the statement, so two scopes never share a result. Create
 * one per request, never share it across requests.
 */
export function createLoader<R, V, S = never>(
	fetch: (where: Expr) => Promise<unknown[]>,
	key: ColRef<unknown, string, V, boolean>,
	options: LoaderOptions<S> = {},
): Loader<R, V> {
	const cache = new Map<string, Promise<R[]>>();
	const batches = new Map<string, Batch<R>>();
	const scope = options.scope;

	const scopeValue = (): unknown => {
		if (!scope) return undefined;
		const v = scope.value;
		return typeof v === 'function' ? (v as () => unknown)() : v;
	};

	function dispatch(scopeKey: string, batch: Batch<R>): Promise<void> {
		batches.delete(scopeKey);
		return runBatch(fetch, key, scope, batch);
	}

	function lookup(value: V): Promise<R[]> {
		const sv = scopeValue();
		const k = norm(value);
		const scopeKey = scope ? norm(sv) : '';
		const cacheKey = `${scopeKey}|${k}`;
		const cached = cache.get(cacheKey);
		if (cached) return cached;
		const pending = new Promise<R[]>((resolve, reject) => {
			let batch = batches.get(scopeKey);
			if (!batch) {
				const created: Batch<R> = {
					scopeValue: sv,
					keys: new Map(),
					waiting: new Map(),
					failures: [],
				};
				batch = created;
				batches.set(scopeKey, created);
				void Promise.resolve().then(() =>
					process.nextTick(() => void dispatch(scopeKey, created)),
				);
			}
			batch.keys.set(k, value);
			batch.waiting.set(k, [...(batch.waiting.get(k) ?? []), resolve]);
			batch.failures.push(reject);
		});
		cache.set(cacheKey, pending);
		pending.catch(() => cache.delete(cacheKey));
		return pending;
	}

	return {
		load: async (value) => (await lookup(value))[0],
		loadAll: (value) => lookup(value),
		clear: () => cache.clear(),
	};
}
