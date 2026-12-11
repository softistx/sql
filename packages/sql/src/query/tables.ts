import type { z } from 'zod';
import { type AnyTable, type ColRef, metaOf, type tableMeta } from '../schema';
import { quote } from './context';
import type { Agg, Computed } from './expr';

/** The TypeScript name a table was declared with. */
export type NameOf<T extends AnyTable> = T[typeof tableMeta]['name'];

/** The column references of a table, by TypeScript key. */
export function refsOf(t: AnyTable): Record<string, ColRef> {
	const out: Record<string, ColRef> = {};
	for (const key of Object.keys(metaOf(t).columns)) {
		out[key] = (t as unknown as Record<string, ColRef>)[key] as ColRef;
	}
	return out;
}

export const tableSql = (t: AnyTable): string => quote(metaOf(t).dbName);

export type Field = ColRef | Agg | Computed;
export type Fields = Readonly<Record<string, Field>>;

/** One table of a query and whether its rows may be absent (left join). */
export interface Source {
	readonly table: AnyTable;
	readonly optional: boolean;
}

/** The Zod schema of a column as selected from a source. */
export function columnSchema(
	sources: ReadonlyMap<string, Source>,
	ref: ColRef,
): z.ZodType {
	const source = sources.get(ref.tableName);
	const column = source ? metaOf(source.table).columns[ref.key] : undefined;
	if (!source || !column) {
		throw new Error(`Column ${ref.tableName}.${ref.key} is not in this query`);
	}
	const base: z.ZodType = column.meta.notNull
		? column.zod
		: column.zod.nullable();
	return source.optional ? base.nullable() : base;
}
