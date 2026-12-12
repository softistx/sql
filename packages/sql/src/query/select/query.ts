import type { z } from 'zod';
import { UsageError } from '../../errors';
import type { AnyTable, ColRef, ColumnsOf } from '../../schema';
import type { ParamCtx } from '../context';
import { type CteDef, collectCtes, writeWith } from '../ctes';
import type { Agg, Computed, Expr } from '../expr';
import type { KeyIn } from '../identity';
import { type RowShape, Runnable, type Runtime } from '../run';
import { matches, rank } from '../search';
import type { Fields } from '../tables';
import { buildSelectBody, tablesOf } from './build';
import { fieldSchema, selectShape, sourcesOf } from './shape';
import type { Prettify, SelectResult, SelectState, TableMap } from './types';

/**
 * A select bound to its db or transaction. `Sch` is the db's schema type, `S`
 * the tables of the query by their schema key, `Nul` the column maps of the
 * left-joined tables.
 */
export class SelectQuery<
	F extends Fields | undefined,
	Sch,
	S extends TableMap,
	Nul,
> extends Runnable<SelectResult<F, S, Nul>> {
	constructor(
		private readonly state: SelectState,
		runtime: Runtime,
	) {
		super(runtime);
	}

	private next<S2 extends TableMap, N2>(
		patch: Partial<SelectState>,
	): SelectQuery<F, Sch, S2, N2> {
		return new SelectQuery<F, Sch, S2, N2>(
			{ ...this.state, ...patch },
			this.runtime,
		);
	}

	innerJoin<T extends AnyTable>(
		table: T,
		on: Expr,
	): SelectQuery<F, Sch, Prettify<S & { [N in KeyIn<Sch, T>]: T }>, Nul> {
		return this.next({
			joins: [...this.state.joins, { kind: 'inner', table, on }],
		});
	}

	/** The joined table's columns become `| null`. */
	leftJoin<T extends AnyTable>(
		table: T,
		on: Expr,
	): SelectQuery<
		F,
		Sch,
		Prettify<S & { [N in KeyIn<Sch, T>]: T }>,
		Nul | ColumnsOf<T>
	> {
		return this.next({
			joins: [...this.state.joins, { kind: 'left', table, on }],
		});
	}

	/** Several calls are joined with `and`. */
	where(condition: Expr): SelectQuery<F, Sch, S, Nul> {
		return this.next({ where: [...this.state.where, condition] });
	}

	groupBy(...columns: ColRef[]): SelectQuery<F, Sch, S, Nul> {
		return this.next({ groupBy: [...this.state.groupBy, ...columns] });
	}

	having(condition: Expr): SelectQuery<F, Sch, S, Nul> {
		return this.next({ having: [...this.state.having, condition] });
	}

	orderBy(
		by: ColRef | Agg | Computed,
		direction: 'asc' | 'desc' = 'asc',
	): SelectQuery<F, Sch, S, Nul> {
		return this.next({ order: [...this.state.order, { by, direction }] });
	}

	/**
	 * Full-text search over a `searchVector()` column: keeps the rows matching
	 * the text (`websearch_to_tsquery`) and, unless `rank: false`, orders them
	 * by `ts_rank`, best first.
	 */
	search(
		column: ColRef,
		text: string,
		options: { readonly rank?: boolean } = {},
	): SelectQuery<F, Sch, S, Nul> {
		const filtered = this.where(matches(column, text));
		return options.rank === false
			? filtered
			: filtered.orderBy(rank(column, text), 'desc');
	}

	limit(count: number): SelectQuery<F, Sch, S, Nul> {
		return this.next({ limit: count });
	}

	offset(count: number): SelectQuery<F, Sch, S, Nul> {
		return this.next({ offset: count });
	}

	distinct(): SelectQuery<F, Sch, S, Nul> {
		return this.next({ distinct: true });
	}

	/** Attaches CTEs the query reads only through raw SQL or a subquery. */
	with(...ctes: AnyTable[]): SelectQuery<F, Sch, S, Nul> {
		return this.next({ withs: [...this.state.withs, ...ctes] });
	}

	/** The picked columns, when the query selects named fields. */
	get selection(): F {
		return this.state.fields as F;
	}

	/** The tables the query reads. */
	get tables(): readonly AnyTable[] {
		return tablesOf(this.state);
	}

	/** The Zod schema of each picked field (used to type a CTE's columns). */
	fieldSchemas(): Record<string, z.ZodType> {
		const fields = this.state.fields;
		if (!fields)
			throw new UsageError('A CTE needs named fields: select({ … })');
		const sources = sourcesOf(this.state);
		return Object.fromEntries(
			Object.entries(fields).map(([alias, field]) => [
				alias,
				fieldSchema(field, sources),
			]),
		);
	}

	/** The query without its `with` prefix (a CTE body). */
	buildBody(ctx: ParamCtx): string {
		return buildSelectBody(this.state, ctx);
	}

	build(ctx: ParamCtx): string {
		const defs: CteDef[] = collectCtes([...this.tables, ...this.state.withs]);
		return writeWith(defs, ctx) + this.buildBody(ctx);
	}

	protected shape(): RowShape {
		return selectShape(this.state, this.runtime.names);
	}
}
