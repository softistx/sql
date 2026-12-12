import { z } from 'zod';
import { ColRef } from '../schema';
import { type Buildable, type ParamCtx, qualified, quote } from './context';

/** A piece of SQL: a condition, an aggregate, a raw fragment. */
export abstract class Expr implements Buildable {
	abstract build(ctx: ParamCtx): string;
	/** True for a condition that always holds (an empty `and()`): an update or delete on it touches every row. */
	get matchesAll(): boolean {
		return false;
	}
}

/** A condition that always holds. */
class AlwaysTrue extends Expr {
	build(): string {
		return 'true';
	}
	override get matchesAll(): boolean {
		return true;
	}
}

class FnExpr extends Expr {
	constructor(private readonly write: (ctx: ParamCtx) => string) {
		super();
	}
	build(ctx: ParamCtx): string {
		return this.write(ctx);
	}
}

export type AggKind = 'count' | 'sum' | 'avg' | 'min' | 'max';

/** An aggregate over a column; `T` is the type it yields. */
export class Agg<T = unknown> extends Expr {
	declare readonly phantom: { readonly type: T };
	constructor(
		readonly kind: AggKind,
		readonly arg: ColRef | undefined,
		readonly distinct: boolean,
	) {
		super();
	}
	build(ctx: ParamCtx): string {
		const inner = this.arg
			? `${this.distinct ? 'distinct ' : ''}${qualified(this.arg, ctx)}`
			: '*';
		const call = `${this.kind}(${inner})`;
		if (this.kind === 'count') return `${call}::int`;
		if (this.kind === 'sum' || this.kind === 'avg') return `${call}::numeric`;
		return call;
	}
	/** The Zod schema of the value this aggregate yields. */
	schema(columnSchema: (ref: ColRef) => z.ZodType): z.ZodType {
		if (this.kind === 'count') return z.number();
		if (this.kind === 'sum' || this.kind === 'avg')
			return z.string().nullable();
		return this.arg ? columnSchema(this.arg).nullable() : z.unknown();
	}
}

/** A computed value (a JSON path, a rank): its SQL, and the schema of what it yields. */
export class Computed<T = unknown> extends Expr {
	declare readonly phantom: { readonly type: T };
	constructor(
		private readonly write: (ctx: ParamCtx) => string,
		private readonly resolve: (
			columnSchema: (ref: ColRef) => z.ZodType,
		) => z.ZodType,
	) {
		super();
	}
	build(ctx: ParamCtx): string {
		return this.write(ctx);
	}
	schema(columnSchema: (ref: ColRef) => z.ZodType): z.ZodType {
		return this.resolve(columnSchema);
	}
}

/** Anything with a type: a column reference or an aggregate. */
export interface Typed<T> {
	readonly phantom: { readonly type: T };
}

/** A value, or a column or aggregate of the same type. */
export type Operand<T> = T | ColRef<unknown, string, T, boolean> | Agg<T>;

/** A source of SQL used as a subquery. */
export type Subquery = Buildable;

/** Writes an operand: a column, an expression or a bound parameter. */
export function operand(value: unknown, ctx: ParamCtx): string {
	if (value instanceof ColRef) return qualified(value, ctx);
	if (value instanceof Expr) return value.build(ctx);
	return ctx.push(value);
}

const binary = <T>(
	left: Typed<T>,
	op: string,
	right: Operand<NoInfer<T>>,
): Expr =>
	new FnExpr((ctx) => `${operand(left, ctx)} ${op} ${operand(right, ctx)}`);

export const eq = <T>(
	left: Typed<T>,
	right: Operand<NoInfer<T>> | null,
): Expr =>
	right === null
		? new FnExpr((ctx) => `${operand(left, ctx)} is null`)
		: binary(left, '=', right);
export const ne = <T>(
	left: Typed<T>,
	right: Operand<NoInfer<T>> | null,
): Expr =>
	right === null
		? new FnExpr((ctx) => `${operand(left, ctx)} is not null`)
		: binary(left, '<>', right);
export const gt = <T>(left: Typed<T>, right: Operand<NoInfer<T>>): Expr =>
	binary(left, '>', right);
export const gte = <T>(left: Typed<T>, right: Operand<NoInfer<T>>): Expr =>
	binary(left, '>=', right);
export const lt = <T>(left: Typed<T>, right: Operand<NoInfer<T>>): Expr =>
	binary(left, '<', right);
export const lte = <T>(left: Typed<T>, right: Operand<NoInfer<T>>): Expr =>
	binary(left, '<=', right);

export const like = (left: Typed<string | null>, pattern: string): Expr =>
	binary(left, 'like', pattern);
export const ilike = (left: Typed<string | null>, pattern: string): Expr =>
	binary(left, 'ilike', pattern);

export const between = <T>(
	left: Typed<T>,
	low: Operand<NoInfer<T>>,
	high: Operand<NoInfer<T>>,
): Expr =>
	new FnExpr(
		(ctx) =>
			`${operand(left, ctx)} between ${operand(low, ctx)} and ${operand(high, ctx)}`,
	);

export const isNull = (left: Typed<unknown>): Expr =>
	new FnExpr((ctx) => `${operand(left, ctx)} is null`);
export const isNotNull = (left: Typed<unknown>): Expr =>
	new FnExpr((ctx) => `${operand(left, ctx)} is not null`);

/** `col in ($1, $2, …)`, or a subquery; an empty list matches nothing. */
export const inArray = <T>(
	left: Typed<T>,
	values: readonly NoInfer<T>[] | Subquery,
): Expr =>
	new FnExpr((ctx) => {
		if (Array.isArray(values)) {
			if (values.length === 0) return 'false';
			return `${operand(left, ctx)} in (${values.map((v) => ctx.push(v)).join(', ')})`;
		}
		return `${operand(left, ctx)} in (${(values as Subquery).build(ctx)})`;
	});

export const notInArray = <T>(
	left: Typed<T>,
	values: readonly NoInfer<T>[],
): Expr =>
	values.length === 0
		? new AlwaysTrue()
		: new FnExpr(
				(ctx) =>
					`${operand(left, ctx)} not in (${values.map((v) => ctx.push(v)).join(', ')})`,
			);

export const exists = (query: Subquery): Expr =>
	new FnExpr((ctx) => `exists (${query.build(ctx)})`);

const join = (
	keyword: string,
	empty: string,
	parts: readonly (Expr | undefined)[],
): Expr => {
	const used = parts.filter((p): p is Expr => p !== undefined);
	const holds = (p: Expr) => p.matchesAll;
	if (keyword === 'and' ? used.every(holds) : used.some(holds))
		return new AlwaysTrue();
	return new FnExpr((ctx) =>
		used.length === 0
			? empty
			: used.map((p) => `(${p.build(ctx)})`).join(` ${keyword} `),
	);
};

/** All conditions hold; `undefined` entries are skipped, so filters can be optional. */
export const and = (...conditions: (Expr | undefined)[]): Expr =>
	join('and', 'true', conditions);
/** One condition holds; `undefined` entries are skipped. */
export const or = (...conditions: (Expr | undefined)[]): Expr =>
	join('or', 'false', conditions);
export const not = (condition: Expr): Expr =>
	new FnExpr((ctx) => `not (${condition.build(ctx)})`);

/** The value proposed for insertion, inside an `on conflict do update`. */
export const excluded = (column: ColRef): Expr =>
	new FnExpr(() => `excluded.${quote(column.dbName)}`);

export const count = (column?: ColRef): Agg<number> =>
	new Agg('count', column, false);
export const countDistinct = (column: ColRef): Agg<number> =>
	new Agg('count', column, true);
/** Sums as exact decimal text (`numeric`), `null` over no rows. */
export const sum = (
	column: ColRef<unknown, string, number | bigint | string | null, boolean>,
): Agg<string | null> => new Agg('sum', column, false);
/** Averages as exact decimal text (`numeric`), `null` over no rows. */
export const avg = (
	column: ColRef<unknown, string, number | bigint | string | null, boolean>,
): Agg<string | null> => new Agg('avg', column, false);
export const min = <T>(
	column: ColRef<unknown, string, T, boolean>,
): Agg<T | null> => new Agg('min', column, false);
export const max = <T>(
	column: ColRef<unknown, string, T, boolean>,
): Agg<T | null> => new Agg('max', column, false);
