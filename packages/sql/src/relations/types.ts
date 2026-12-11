import type { Expr } from '../query/expr';
import type { NameOf } from '../query/tables';
import type { AnyTable, ColumnsOf, Row } from '../schema';
import type { Many, One } from './define';

type Prettify<T> = { [K in keyof T]: T[K] } & {};

/** The relations declared on table `T`, or none. */
export type RelsOf<G, T extends AnyTable> =
	NameOf<T> extends keyof G ? G[NameOf<T>] : Record<never, never>;

type TargetOf<X> =
	X extends One<infer T, boolean> ? T : X extends Many<infer T> ? T : never;

/** Column keys of a table, each with an optional direction; key order is the sort order. */
export type OrderBy<T extends AnyTable> = {
	readonly [K in keyof ColumnsOf<T>]?: 'asc' | 'desc';
};

/** Options of a relation that loads several rows. */
export interface ManyOptions<G, T extends AnyTable> {
	readonly with?: WithArg<G, T>;
	/** Receives the table under its query alias: use its columns, not the schema's. */
	readonly where?: (table: T) => Expr;
	readonly orderBy?: OrderBy<T>;
	readonly limit?: number;
}

export interface OneOptions<G, T extends AnyTable> {
	readonly with?: WithArg<G, T>;
}

/** The `with` argument: only declared relations, recursively. */
export type WithArg<G, T extends AnyTable> = {
	readonly [K in keyof RelsOf<G, T>]?: RelsOf<G, T>[K] extends Many<infer U>
		? true | ManyOptions<G, U>
		: RelsOf<G, T>[K] extends One<infer U, boolean>
			? true | OneOptions<G, U>
			: never;
};

/** Rejects unknown relation names at every depth (an excess-property check for inferred generics). */
export type CheckWith<G, T extends AnyTable, W> = {
	readonly [K in keyof W]: K extends keyof RelsOf<G, T>
		? W[K] extends { readonly with: infer W2 }
			? Omit<W[K], 'with'> & {
					readonly with: CheckWith<G, TargetOf<RelsOf<G, T>[K]>, W2>;
				}
			: W[K]
		: never;
};

type SubWith<W> = W extends { readonly with: infer X }
	? X
	: Record<never, never>;

/** A row of `T` plus the relations asked for, exactly and nothing else. */
export type FindRow<G, T extends AnyTable, W> = Prettify<
	Row<T> & {
		[K in keyof W & keyof RelsOf<G, T>]: RelsOf<G, T>[K] extends infer X
			? X extends One<infer U, infer N>
				? N extends true
					? FindRow<G, U, SubWith<W[K]>> | null
					: FindRow<G, U, SubWith<W[K]>>
				: X extends Many<infer U>
					? FindRow<G, U, SubWith<W[K]>>[]
					: never
			: never;
	}
>;

export interface FindOptions<G, T extends AnyTable, W> {
	readonly where?: Expr | ((table: T) => Expr);
	readonly orderBy?: OrderBy<T>;
	readonly limit?: number;
	readonly offset?: number;
	readonly with?: W & CheckWith<G, T, W>;
}
