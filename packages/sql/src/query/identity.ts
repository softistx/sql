import type { AnyTable, ColumnMap, ColumnsOf, Row } from '../schema';
import type { AliasInfo, aliasTag } from '../schema/alias';

/**
 * Whether two column maps are the same type, by mutual assignability: a map
 * with extra columns does not match. Two tables declared with identical column
 * maps share one identity.
 */
export type Same<A, B> = [A] extends [B]
	? [B] extends [A]
		? true
		: false
	: false;

/** `true` when the column map `C` is one of the members of the union `U`. */
export type Member<C, U> = true extends (U extends unknown ? Same<C, U> : never)
	? true
	: false;

/** What a schema object holds under its keys, tables and everything else. */
export type SchemaShape = Readonly<Record<string, unknown>>;

/** The key a table has in the schema `Sch`; an alias and a CTE table carry their own name. */
export type KeyIn<Sch, T extends AnyTable> = T extends {
	readonly [aliasTag]: AliasInfo<infer N>;
}
	? N
	: T extends { readonly cteName: infer N extends string }
		? N
		: {
				[K in keyof Sch & string]: Sch[K] extends AnyTable
					? Same<ColumnsOf<Sch[K]>, ColumnsOf<T>> extends true
						? K
						: never
					: never;
			}[keyof Sch & string];

/** The row type of a table in `Sch`, by its key. */
export type RowOf<Sch, K extends keyof Sch> = Sch[K] extends AnyTable
	? Row<Sch[K]>
	: never;

export type { ColumnMap };
