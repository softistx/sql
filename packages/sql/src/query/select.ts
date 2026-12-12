import { z } from 'zod';
import { UsageError } from '../errors';
import {
	type AnyTable,
	ColRef,
	type ColumnsOf,
	type Row,
	selectSchema,
} from '../schema';
import { type ParamCtx, qualified, quote, tableSql } from './context';
import { type CteDef, collectCtes, writeWith } from './ctes';
import type { Agg, Computed, Expr } from './expr';
import type { KeyIn, Member } from './identity';
import { type RowShape, Runnable, type Runtime } from './run';
import { matches, rank } from './search';
import {
	columnSchema,
	type Field,
	type Fields,
	refsOf,
	type Source,
} from './tables';

type Prettify<T> = { [K in keyof T]: T[K] } & {};
type TableMap = Readonly<Record<string, AnyTable>>;
type IsUnion<T, U = T> = T extends unknown
	? [U] extends [T]
		? false
		: true
	: never;

/** The shape of a picked-columns result; columns of a left-joined table are `| null`. */
export type Picked<F extends Fields, Nul> = Prettify<{
	-readonly [K in keyof F]: F[K] extends ColRef<
		infer C,
		string,
		infer T,
		infer NotNull
	>
		? Member<C, Nul> extends true
			? T | null
			: NotNull extends true
				? T
				: T | null
		: F[K] extends Agg<infer A>
			? A
			: F[K] extends Computed<infer V>
				? V
				: never;
}>;

type AllRows<S extends TableMap, Nul> =
	IsUnion<keyof S> extends false
		? Row<S[keyof S]>
		: {
				[K in keyof S]: Member<ColumnsOf<S[K]>, Nul> extends true
					? Row<S[K]> | null
					: Row<S[K]>;
			};

type SelectResult<
	F extends Fields | undefined,
	S extends TableMap,
	Nul,
> = F extends Fields ? Picked<F, Nul> : AllRows<S, Nul>;

interface JoinDef {
	readonly kind: 'inner' | 'left';
	readonly table: AnyTable;
	readonly on: Expr;
}

interface OrderDef {
	readonly by: Field;
	readonly direction: 'asc' | 'desc';
}

interface SelectState {
	readonly fields: Fields | undefined;
	readonly root: AnyTable;
	readonly joins: readonly JoinDef[];
	readonly where: readonly Expr[];
	readonly groupBy: readonly ColRef[];
	readonly having: readonly Expr[];
	readonly order: readonly OrderDef[];
	readonly limit: number | undefined;
	readonly offset: number | undefined;
	readonly distinct: boolean;
	readonly withs: readonly AnyTable[];
}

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
		return [this.state.root, ...this.state.joins.map((j) => j.table)];
	}

	/** The Zod schema of each picked field (used to type a CTE's columns). */
	fieldSchemas(): Record<string, z.ZodType> {
		const fields = this.state.fields;
		if (!fields)
			throw new UsageError('A CTE needs named fields: select({ … })');
		const sources = this.sources();
		return Object.fromEntries(
			Object.entries(fields).map(([alias, field]) => [
				alias,
				this.fieldSchema(field, sources),
			]),
		);
	}

	private sources(): Map<AnyTable, Source> {
		const map = new Map<AnyTable, Source>();
		map.set(this.state.root, { table: this.state.root, optional: false });
		for (const j of this.state.joins) {
			map.set(j.table, { table: j.table, optional: j.kind === 'left' });
		}
		return map;
	}

	private fieldSchema(field: Field, sources: Map<AnyTable, Source>): z.ZodType {
		return field instanceof ColRef
			? columnSchema(sources, field)
			: field.schema((ref) => columnSchema(sources, ref));
	}

	/** The query without its `with` prefix (a CTE body). */
	buildBody(ctx: ParamCtx): string {
		const s = this.state;
		const parts: string[] = [];
		parts.push(`select ${s.distinct ? 'distinct ' : ''}${this.writeList(ctx)}`);
		parts.push(`from ${tableSql(s.root, ctx)}`);
		for (const j of s.joins) {
			parts.push(
				`${j.kind} join ${tableSql(j.table, ctx)} on ${j.on.build(ctx)}`,
			);
		}
		if (s.where.length > 0) {
			parts.push(
				`where ${s.where.map((w) => `(${w.build(ctx)})`).join(' and ')}`,
			);
		}
		if (s.groupBy.length > 0) {
			parts.push(
				`group by ${s.groupBy.map((c) => qualified(c, ctx)).join(', ')}`,
			);
		}
		if (s.having.length > 0) {
			parts.push(
				`having ${s.having.map((h) => `(${h.build(ctx)})`).join(' and ')}`,
			);
		}
		if (s.order.length > 0) {
			parts.push(
				`order by ${s.order.map((o) => `${o.by instanceof ColRef ? qualified(o.by, ctx) : o.by.build(ctx)} ${o.direction}`).join(', ')}`,
			);
		}
		if (s.limit !== undefined) parts.push(`limit ${ctx.push(s.limit)}`);
		if (s.offset !== undefined) parts.push(`offset ${ctx.push(s.offset)}`);
		return parts.join(' ');
	}

	build(ctx: ParamCtx): string {
		const defs: CteDef[] = collectCtes([...this.tables, ...this.state.withs]);
		return writeWith(defs, ctx) + this.buildBody(ctx);
	}

	private get nested(): boolean {
		return this.state.fields === undefined && this.state.joins.length > 0;
	}

	private writeList(ctx: ParamCtx): string {
		const fields = this.state.fields;
		if (fields) {
			return Object.entries(fields)
				.map(
					([alias, f]) =>
						`${f instanceof ColRef ? qualified(f, ctx) : f.build(ctx)} as ${quote(alias)}`,
				)
				.join(', ');
		}
		const cols: string[] = [];
		for (const t of this.tables) {
			for (const [key, ref] of Object.entries(refsOf(t))) {
				const alias = this.nested ? `${ctx.names.keyOf(t)}.${key}` : key;
				cols.push(`${qualified(ref, ctx)} as ${quote(alias)}`);
			}
		}
		return cols.join(', ');
	}

	protected shape(): RowShape {
		const sources = this.sources();
		if (this.state.fields) {
			const fields = this.state.fields;
			return {
				schema: () =>
					z.object(
						Object.fromEntries(
							Object.entries(fields).map(([a, f]) => [
								a,
								this.fieldSchema(f, sources),
							]),
						),
					),
			};
		}
		if (!this.nested) {
			const root = this.state.root;
			return { schema: () => selectSchema(root) };
		}
		const names = this.runtime.names;
		const nameOf = (t: AnyTable): string => names.keyOf(t);
		const optional = new Set(
			this.state.joins
				.filter((j) => j.kind === 'left')
				.map((j) => nameOf(j.table)),
		);
		return {
			decode: (row) => {
				const out: Record<string, Record<string, unknown> | null> = {};
				for (const t of this.tables) out[nameOf(t)] = {};
				for (const [alias, value] of Object.entries(row)) {
					const dot = alias.indexOf('.');
					const target = out[alias.slice(0, dot)];
					if (target) target[alias.slice(dot + 1)] = value;
				}
				for (const name of optional) {
					const group = out[name];
					if (group && Object.values(group).every((v) => v === null))
						out[name] = null;
				}
				return out;
			},
			schema: () =>
				z.object(
					Object.fromEntries(
						this.tables.map((t) => [
							nameOf(t),
							optional.has(nameOf(t))
								? selectSchema(t).nullable()
								: selectSchema(t),
						]),
					),
				),
		};
	}
}

export class SelectStart<F extends Fields | undefined, Sch> {
	constructor(
		private readonly fields: F,
		private readonly runtime: Runtime,
	) {}

	from<T extends AnyTable>(
		table: T,
	): SelectQuery<F, Sch, { [N in KeyIn<Sch, T>]: T }, never> {
		return new SelectQuery(
			{
				fields: this.fields,
				root: table,
				joins: [],
				where: [],
				groupBy: [],
				having: [],
				order: [],
				limit: undefined,
				offset: undefined,
				distinct: false,
				withs: [],
			},
			this.runtime,
		);
	}
}
