import type { z } from 'zod';
import { UsageError } from '../errors';
import { type AnyTable, type ColRef, metaOf } from '../schema';
import type { Agg, Computed } from './expr';

/** The column references of a table, by TypeScript key. */
export function refsOf(t: AnyTable): Record<string, ColRef> {
	const out: Record<string, ColRef> = {};
	for (const key of Object.keys(metaOf(t).columns)) {
		out[key] = (t as unknown as Record<string, ColRef>)[key] as ColRef;
	}
	return out;
}

export type Field = ColRef | Agg | Computed;
export type Fields = Readonly<Record<string, Field>>;

/** One table of a query and whether its rows may be absent (left join). */
export interface Source {
	readonly table: AnyTable;
	readonly optional: boolean;
}

/** The Zod schema of a column as selected from a source. */
export function columnSchema(
	sources: ReadonlyMap<AnyTable, Source>,
	ref: ColRef,
): z.ZodType {
	const source = sources.get(ref.table);
	const column = source ? metaOf(source.table).columns[ref.key] : undefined;
	if (!source || !column) {
		throw new UsageError(`Column "${ref.key}" is not in this query`);
	}
	const base: z.ZodType = column.meta.notNull
		? column.zod
		: column.zod.nullable();
	return source.optional ? base.nullable() : base;
}
