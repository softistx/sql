import { z } from 'zod';
import type { AnyColumn } from './column';
import { type AnyTable, metaOf } from './table';
import type { Insert, Row, Update } from './types';

function build(
	t: AnyTable,
	field: (column: AnyColumn, base: z.ZodType) => z.ZodType,
	skipGenerated = false,
): z.ZodType {
	const shape: Record<string, z.ZodType> = {};
	for (const [key, column] of Object.entries(metaOf(t).columns)) {
		if (column.meta.generated !== undefined && skipGenerated) continue;
		const base: z.ZodType = column.meta.notNull
			? column.zod
			: column.zod.nullable();
		shape[key] = field(column, base);
	}
	return z.object(shape);
}

/** Validates a row as read: every column present, nullable ones may be null. */
export const selectSchema = <T extends AnyTable>(t: T) =>
	build(t, (_, base) => base) as unknown as z.ZodType<Row<T>>;

/** Validates an insert: columns without a default are required when not null. */
export const insertSchema = <T extends AnyTable>(t: T) =>
	build(
		t,
		(column, base) =>
			column.meta.notNull && column.meta.default === undefined
				? base
				: base.optional(),
		true,
	) as unknown as z.ZodType<Insert<T>>;

/** Validates an update: every column optional, the primary key left out. */
export const updateSchema = <T extends AnyTable>(t: T) => {
	const columns = metaOf(t).columns;
	const shape: Record<string, z.ZodType> = {};
	for (const [key, column] of Object.entries(columns)) {
		if (column.meta.primaryKey || column.meta.generated !== undefined) continue;
		const base: z.ZodType = column.meta.notNull
			? column.zod
			: column.zod.nullable();
		shape[key] = base.optional();
	}
	return z.object(shape) as unknown as z.ZodType<Update<T>>;
};
