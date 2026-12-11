import type { Executor } from '../connection/types';
import { type ParamCtx, quote } from '../query/context';
import type { Expr } from '../query/expr';
import { type RowShape, Runnable, type RunOptions } from '../query/run';
import { refsOf, tableSql } from '../query/tables';
import { type AnyTable, metaOf } from '../schema';
import { decodeRoot, resultSchema } from './decode';
import type { Registry, RelRecord } from './define';
import { type EmitContext, orderSql, relationColumns, whereOf } from './emit';
import type { FindSpec, NodeSpec } from './spec';
import type { FindOptions, FindRow, WithArg } from './types';

const NONE: RelRecord = {};

/** One statement that reads a table and the relations asked for, as a typed tree. */
export class FindQuery<Row> extends Runnable<Row> {
	constructor(
		private readonly spec: FindSpec,
		private readonly registry: Registry,
	) {
		super();
	}

	private relationsOf = (table: AnyTable): RelRecord =>
		this.registry.byName.get(metaOf(table).name) ?? NONE;

	/** The same query limited to one row. */
	one(): FindQuery<Row> {
		return new FindQuery({ ...this.spec, limit: 1 }, this.registry);
	}

	build(params: ParamCtx): string {
		let n = 0;
		const ctx: EmitContext = {
			params,
			relationsOf: this.relationsOf,
			next: () => ++n,
		};
		const { table, ...rest } = this.spec;
		const root = metaOf(table).dbName;
		const columns = Object.entries(refsOf(table)).map(
			([key, ref]) => `${ref.qualified} as ${quote(key)}`,
		);
		for (const { name, sql } of relationColumns(table, root, rest, ctx)) {
			columns.push(`${sql} as ${quote(name)}`);
		}
		const parts = [`select ${columns.join(', ')}`, `from ${tableSql(table)}`];
		const where = whereOf(rest, table);
		if (where) parts.push(`where ${where.build(params)}`);
		const order = orderSql(table, root, rest.orderBy);
		if (order) parts.push(order.trim());
		if (rest.limit !== undefined)
			parts.push(`limit ${params.push(rest.limit)}`);
		if (rest.offset !== undefined)
			parts.push(`offset ${params.push(rest.offset)}`);
		return parts.join(' ');
	}

	protected shape(): RowShape {
		const { table, ...rest } = this.spec;
		return {
			decode: (row) => decodeRoot(table, row, rest, this.relationsOf),
			schema: () => resultSchema(table, rest, this.relationsOf),
		};
	}
}

/** The database handle of `relational`, with `find` and `findFirst` over the declared relations. */
export interface Relational<G> {
	/** The statement alone: `toSQL()` to inspect it, `run(executor)` to execute it. */
	query<
		T extends AnyTable,
		const W extends WithArg<G, T> = Record<never, never>,
	>(table: T, options?: FindOptions<G, T, W>): FindQuery<FindRow<G, T, W>>;
	find<
		T extends AnyTable,
		const W extends WithArg<G, T> = Record<never, never>,
	>(
		table: T,
		options?: FindOptions<G, T, W>,
		run?: RunOptions,
	): Promise<FindRow<G, T, W>[]>;
	findFirst<
		T extends AnyTable,
		const W extends WithArg<G, T> = Record<never, never>,
	>(
		table: T,
		options?: FindOptions<G, T, W>,
		run?: RunOptions,
	): Promise<FindRow<G, T, W> | undefined>;
}

/**
 * Binds a `Db` or `Tx` to the declared relations: `find` reads a table and its
 * `with` tree in one statement. Bind a transaction to read inside it.
 */
export function relational<G>(
	executor: Executor,
	registry: Registry<G>,
): Relational<G> {
	const query = (
		table: AnyTable,
		options: FindOptions<G, AnyTable, never> = {},
	) =>
		new FindQuery<never>(
			{ table, ...(options as NodeSpec) },
			registry as Registry,
		);
	return {
		query: query as Relational<G>['query'],
		find: ((
			table: AnyTable,
			options?: FindOptions<G, AnyTable, never>,
			run?: RunOptions,
		) => query(table, options).run(executor, run)) as Relational<G>['find'],
		findFirst: ((
			table: AnyTable,
			options?: FindOptions<G, AnyTable, never>,
			run?: RunOptions,
		) =>
			query(table, options)
				.one()
				.first(executor, run)) as Relational<G>['findFirst'],
	};
}

export type { Expr };
