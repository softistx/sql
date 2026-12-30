import type { SchemaShape } from '../query/identity';
import { DeleteQuery, InsertQuery, UpdateQuery } from '../query/mutate';
import type { Runtime } from '../query/run';
import { SelectStart } from '../query/select';
import { makeSql } from '../query/sql';
import type { Fields } from '../query/tables';
import { FindFirst, FindQuery } from '../relations/find';
import {
	createLoader,
	type Loader,
	type LoaderOptions,
} from '../relations/loader';
import type { FindSpec, NodeSpec } from '../relations/spec';
import type { FindOptions, FindRow, WithArg } from '../relations/types';
import { Repository } from '../repository/repository';
import type { AnyTable, ColRef, PlainTable, Row, SchemaNames } from '../schema';
import { refuseAlias } from '../schema/alias';
import { makeScoped, type Scoped, type ScopeHost } from './scoped';
import type { Executor } from './types';

/**
 * What a db and a transaction both do: build and run statements, read a tree of
 * relations, batch lookups, open a repository. Every builder is bound to its
 * connection and to the db's table names; awaiting it runs it.
 */
export interface Operations<S extends SchemaShape = SchemaShape>
	extends Executor {
	/** The names the schema object gave the tables. */
	readonly names: SchemaNames;
	/** `select().from(t)` takes every column; `select({ a: t.a, n: count() })` picks and names. */
	select(): SelectStart<undefined, S>;
	select<const F extends Fields>(fields: F): SelectStart<F, S>;
	insert<T extends PlainTable>(table: T): InsertQuery<T>;
	update<T extends PlainTable>(table: T): UpdateQuery<T>;
	delete<T extends PlainTable>(table: T): DeleteQuery<T>;
	/** A tagged template: values become parameters, columns and tables quoted names. */
	readonly sql: ReturnType<typeof makeSql>;
	/** A table and the relations asked for, as one statement and a typed tree. */
	find<
		T extends PlainTable,
		const W extends WithArg<S, T> = Record<never, never>,
	>(table: T, options?: FindOptions<S, T, W>): FindQuery<FindRow<S, T, W>>;
	findFirst<
		T extends PlainTable,
		const W extends WithArg<S, T> = Record<never, never>,
	>(table: T, options?: FindOptions<S, T, W>): FindFirst<FindRow<S, T, W>>;
	/** A per-request batching loader, see `Loader`. Create one per request. */
	loader<T extends PlainTable, V, Sc = never>(
		table: T,
		key: ColRef<unknown, string, V, boolean>,
		options?: LoaderOptions<Sc>,
	): Loader<Row<T>, V>;
	/** Typed access to one table, with scoping, soft delete and versions. */
	repository<T extends PlainTable>(table: T): Repository<T>;
	/**
	 * `find`, `findFirst` and `loader` limited to one tenant. Each statement runs
	 * in a transaction that sets `app.tenant`, so row-level security passes, and
	 * filters the tenant column of the root and of every related tenant table in
	 * code. Tables without a tenant are left alone. Plain `find` stays for code
	 * that relies on row-level security alone.
	 */
	scoped(tenantId: string): Scoped<S>;
}

/** Builds the operations of one connection. `host` is the db or transaction that owns them. */
export function makeOperations<S extends SchemaShape>(
	runtime: Runtime,
	names: SchemaNames,
	host: () => ScopeHost,
): Operations<S> {
	const find = (table: AnyTable, options: object = {}): FindQuery<never> =>
		new FindQuery<never>(
			{ table, ...(options as NodeSpec) } satisfies FindSpec,
			runtime,
		);
	const ops = {
		names,
		query: (text: string, params: readonly unknown[] = []) =>
			runtime.executor.query(text, params),
		select: (fields?: Fields) => new SelectStart(fields, runtime),
		insert: (table: AnyTable) => {
			refuseAlias(table, 'insert');
			return new InsertQuery(runtime, table);
		},
		update: (table: AnyTable) => {
			refuseAlias(table, 'update');
			return new UpdateQuery(runtime, table);
		},
		delete: (table: AnyTable) => {
			refuseAlias(table, 'delete');
			return new DeleteQuery(runtime, table);
		},
		sql: makeSql(runtime),
		find,
		findFirst: (table: AnyTable, options?: object) =>
			new FindFirst(find(table, options).one()),
		loader: (
			table: AnyTable,
			key: ColRef<unknown, string, unknown, boolean>,
			options?: LoaderOptions<unknown>,
		) => {
			refuseAlias(table, 'loader');
			return createLoader(
				(where) =>
					new SelectStart(undefined, runtime).from(table).where(where).all(),
				key,
				options,
			);
		},
		repository: (table: AnyTable) => new Repository(host(), table),
		scoped: (tenantId: string) => makeScoped(runtime, host, tenantId),
	};
	return ops as unknown as Operations<S>;
}
