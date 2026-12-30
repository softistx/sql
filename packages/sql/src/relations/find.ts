import type { Compiled } from '../query/context';
import { type ParamCtx, qualified, quote, tableSql } from '../query/context';
import { and, type Expr } from '../query/expr';
import {
	type RowShape,
	Runnable,
	type RunOptions,
	type Runtime,
} from '../query/run';
import { refsOf } from '../query/tables';
import type { AnyTable } from '../schema';
import { refuseAlias } from '../schema/alias';
import { decodeRoot, resultSchema } from './decode';
import type { RelRecord } from './define';
import {
	type EmitContext,
	orderSql,
	relationColumns,
	tenantOf,
	whereOf,
} from './emit';
import type { FindSpec } from './spec';

/** One statement that reads a table and the relations asked for, as a typed tree. */
export class FindQuery<Row> extends Runnable<Row> {
	constructor(
		private readonly spec: FindSpec,
		runtime: Runtime,
	) {
		super(runtime);
		refuseAlias(spec.table, 'find');
	}

	private relationsOf = (table: AnyTable): RelRecord =>
		this.runtime.names.relationsOf(table) as RelRecord;

	/** The same query limited to one row. */
	one(): FindQuery<Row> {
		return new FindQuery({ ...this.spec, limit: 1 }, this.runtime);
	}

	build(params: ParamCtx): string {
		let n = 0;
		const ctx: EmitContext = {
			params,
			relationsOf: this.relationsOf,
			tenantId: this.spec.tenantId,
			next: () => ++n,
		};
		const { table, tenantId, ...rest } = this.spec;
		const root = params.names.nameOf(table);
		const columns = Object.entries(refsOf(table)).map(
			([key, ref]) => `${qualified(ref, params)} as ${quote(key)}`,
		);
		for (const { name, sql } of relationColumns(table, root, rest, ctx)) {
			columns.push(`${sql} as ${quote(name)}`);
		}
		const parts = [
			`select ${columns.join(', ')}`,
			`from ${tableSql(table, params)}`,
		];
		const given = whereOf(rest, table);
		const scope = tenantOf(table, tenantId);
		const where = given && scope ? and(given, scope) : (given ?? scope);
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

/** `findFirst`: the same statement limited to one row; awaiting it gives the row or `undefined`. */
export class FindFirst<Row> implements PromiseLike<Row | undefined> {
	constructor(private readonly query: FindQuery<Row>) {}

	toSQL(): Compiled {
		return this.query.toSQL();
	}

	run(options?: RunOptions): Promise<Row | undefined> {
		return this.query.first(options);
	}

	// biome-ignore lint/suspicious/noThenProperty: builders are thenable on purpose: awaiting one runs it
	then<A = Row | undefined, B = never>(
		onFulfilled?: ((value: Row | undefined) => A | PromiseLike<A>) | null,
		onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		return this.run().then(onFulfilled, onRejected);
	}
}

export type { Expr };
