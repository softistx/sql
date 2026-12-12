import type { AnyTable, ColRef, ColumnsOf, Row } from '../../schema';
import type { Agg, Computed, Expr } from '../expr';
import type { Member } from '../identity';
import type { Field, Fields } from '../tables';

export type Prettify<T> = { [K in keyof T]: T[K] } & {};
export type TableMap = Readonly<Record<string, AnyTable>>;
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

export type SelectResult<
	F extends Fields | undefined,
	S extends TableMap,
	Nul,
> = F extends Fields ? Picked<F, Nul> : AllRows<S, Nul>;

export interface JoinDef {
	readonly kind: 'inner' | 'left';
	readonly table: AnyTable;
	readonly on: Expr;
}

export interface OrderDef {
	readonly by: Field;
	readonly direction: 'asc' | 'desc';
}

export interface SelectState {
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
