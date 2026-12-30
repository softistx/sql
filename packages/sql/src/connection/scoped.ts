import { ScopeError } from '../errors';
import type { SchemaShape } from '../query/identity';
import type { Runtime } from '../query/run';
import { SelectStart } from '../query/select';
import { FindFirst, FindQuery } from '../relations/find';
import { createLoader, type LoaderOptions } from '../relations/loader';
import type { FindSpec, NodeSpec } from '../relations/spec';
import type { RepoHost, RepoTx } from '../repository/repository';
import { inTenant } from '../repository/tenant';
import { type AnyTable, type ColRef, metaOf } from '../schema';
import { refuseAlias } from '../schema/alias';
import type { Operations } from './operations';
import type { Executor } from './types';

/** `find`, `findFirst` and `loader` limited to one tenant, see `Operations.scoped`. */
export type Scoped<S extends SchemaShape> = Pick<
	Operations<S>,
	'find' | 'findFirst' | 'loader'
>;

/** A host that also runs plain statements, which a db and a transaction both do. */
export interface ScopeHost extends RepoHost {
	transaction<V>(fn: (tx: RepoTx & Executor) => Promise<V>): Promise<V>;
}

/**
 * The reads of one tenant: each statement runs in a transaction of its own on a
 * db, or on the `Tx` itself, whose one tenant it sets or checks (`tenant-mismatch`),
 * for row-level security, and filters the tenant column of the root table and of
 * every related tenant table in code.
 */
export function makeScoped(
	runtime: Runtime,
	host: () => ScopeHost,
	tenantId: string,
): Scoped<never> {
	if (tenantId === '') throw new ScopeError('scoped() needs a tenant id');
	const scoped: Runtime = {
		...runtime,
		executor: {
			query: (text, params = []) => {
				return inTenant(
					host(),
					tenantId,
					false,
					(tx) => tx.query(text, params) as Promise<never[]>,
				);
			},
		},
	};
	const find = (table: AnyTable, options: object = {}): FindQuery<never> =>
		new FindQuery<never>(
			{ table, ...(options as NodeSpec), tenantId } satisfies FindSpec,
			scoped,
		);
	return {
		find,
		findFirst: (table: AnyTable, options?: object) =>
			new FindFirst(find(table, options).one()),
		loader: (
			table: AnyTable,
			key: ColRef<unknown, string, unknown, boolean>,
			options?: LoaderOptions<unknown>,
		) => {
			refuseAlias(table, 'loader');
			const column = tenantColumn(table);
			return createLoader(
				(where) =>
					new SelectStart(undefined, scoped).from(table).where(where).all(),
				key,
				column ? { ...options, scope: { column, value: tenantId } } : options,
			);
		},
	} as unknown as Scoped<never>;
}

function tenantColumn(
	table: AnyTable,
): ColRef<unknown, string, string, boolean> | undefined {
	const key = metaOf(table).tenant;
	return key === undefined
		? undefined
		: ((table as unknown as Record<string, ColRef>)[key] as ColRef<
				unknown,
				string,
				string,
				boolean
			>);
}
