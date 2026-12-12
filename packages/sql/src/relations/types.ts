import type { Expr } from '../query/expr';
import type { Same } from '../query/identity';
import type { AnyTable, ColumnsOf, Row } from '../schema';
import type { Many, One, RelationSet } from './define';

type Prettify<T> = { [K in keyof T]: T[K] } & {};

type UnionToIntersection<U> = (
	U extends unknown
		? (arg: U) => void
		: never
) extends (arg: infer I) => void
	? I
	: never;

/** The relation records of the sets in `S` that belong to table `T` (identical column map). */
type SetsOf<S, T extends AnyTable> = {
	[K in keyof S]: S[K] extends RelationSet<infer U, infer R>
		? Same<ColumnsOf<U>, ColumnsOf<T>> extends true
			? R
			: never
		: never;
}[keyof S];

/** The relations declared on table `T` in the schema `S`, or none. */
export type RelsOf<S, T extends AnyTable> = [SetsOf<S, T>] extends [never]
	? Record<never, never>
	: UnionToIntersection<SetsOf<S, T>>;

type TargetOf<X> =
	X extends One<infer T, boolean> ? T : X extends Many<infer T> ? T : never;

/** Column keys of a table, each with an optional direction; key order is the sort order. */
export type OrderBy<T extends AnyTable> = {
	readonly [K in keyof ColumnsOf<T>]?: 'asc' | 'desc';
};

/** Options of a relation that loads several rows. */
export interface ManyOptions<S, T extends AnyTable> {
	readonly with?: WithArg<S, T>;
	/** Receives the table under its query alias: use its columns, not the schema's. */
	readonly where?: (table: T) => Expr;
	readonly orderBy?: OrderBy<T>;
	readonly limit?: number;
}

export interface OneOptions<S, T extends AnyTable> {
	readonly with?: WithArg<S, T>;
}

/** The `with` argument: only declared relations, recursively. */
export type WithArg<S, T extends AnyTable> = {
	readonly [K in keyof RelsOf<S, T>]?: RelsOf<S, T>[K] extends Many<infer U>
		? true | ManyOptions<S, U>
		: RelsOf<S, T>[K] extends One<infer U, boolean>
			? true | OneOptions<S, U>
			: never;
};

/** Rejects unknown relation names at every depth (an excess-property check for inferred generics). */
export type CheckWith<S, T extends AnyTable, W> = {
	readonly [K in keyof W]: K extends keyof RelsOf<S, T>
		? W[K] extends { readonly with: infer W2 }
			? Omit<W[K], 'with'> & {
					readonly with: CheckWith<S, TargetOf<RelsOf<S, T>[K]>, W2>;
				}
			: W[K]
		: never;
};

type SubWith<W> = W extends { readonly with: infer X }
	? X
	: Record<never, never>;

/** A row of `T` plus the relations asked for, exactly and nothing else. */
export type FindRow<S, T extends AnyTable, W> = Prettify<
	Row<T> & {
		[K in keyof W & keyof RelsOf<S, T>]: RelsOf<S, T>[K] extends infer X
			? X extends One<infer U, infer N>
				? N extends true
					? FindRow<S, U, SubWith<W[K]>> | null
					: FindRow<S, U, SubWith<W[K]>>
				: X extends Many<infer U>
					? FindRow<S, U, SubWith<W[K]>>[]
					: never
			: never;
	}
>;

export interface FindOptions<S, T extends AnyTable, W> {
	readonly where?: Expr | ((table: T) => Expr);
	readonly orderBy?: OrderBy<T>;
	readonly limit?: number;
	readonly offset?: number;
	readonly with?: W & CheckWith<S, T, W>;
}
