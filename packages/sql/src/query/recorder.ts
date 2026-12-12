import type { Executor, Operations } from '../connection';
import { makeOperations } from '../connection/operations';
import { nameTables } from '../schema';
import type { SchemaShape } from './identity';

/**
 * Operations over a fake executor that records every statement and answers
 * `rows`: for specs that check the SQL without a database.
 */
export function recorder<const S extends SchemaShape>(
	schema: S,
	rows: Record<string, unknown>[] = [],
	options: { readonly validate?: boolean } = {},
): {
	readonly calls: { text: string; params: readonly unknown[] }[];
	readonly db: Operations<S>;
} {
	const calls: { text: string; params: readonly unknown[] }[] = [];
	const executor: Executor = {
		query: async <T>(text: string, params: readonly unknown[] = []) => {
			calls.push({ text, params });
			return Object.assign([...rows], { count: rows.length }) as unknown as T[];
		},
	};
	const names = nameTables(schema);
	const db = makeOperations<S>(
		{ executor, names, validate: options.validate },
		names,
		() => {
			throw new Error('recorder: no repository');
		},
	);
	return { calls, db };
}
