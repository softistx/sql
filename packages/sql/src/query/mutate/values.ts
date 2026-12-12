import { UsageError } from '../../errors';
import {
	type AnyColumn,
	type AnyTable,
	type ColRef,
	describeTable,
	metaOf,
	type Update,
} from '../../schema';
import { type ParamCtx, quote } from '../context';
import { Expr } from '../expr';
import { stringifyJson } from '../json-text';
import { refsOf } from '../tables';

/** Values for `set`: a value, or an expression such as `excluded(col)`. */
export type SetValues<T extends AnyTable> = {
	[K in keyof Update<T>]: Update<T>[K] | Expr;
};

export function columnOf(t: AnyTable, key: string): AnyColumn {
	const column = metaOf(t).columns[key];
	if (!column)
		throw new UsageError(`"${key}" is not a column of ${describeTable(t)}`);
	return column;
}

export const dbNameOf = (t: AnyTable, key: string): string =>
	columnOf(t, key).meta.dbName ?? (refsOf(t)[key] as ColRef).dbName;

/**
 * Writes one value: an expression inline, a JSON value as `$n::text::jsonb`
 * (stringified here, so a string, a number or a boolean is stored as itself and
 * a JSON-looking string stays a string), the rest as a parameter.
 */
export function writeValue(
	column: AnyColumn,
	value: unknown,
	ctx: ParamCtx,
): string {
	if (value instanceof Expr) return value.build(ctx);
	if (column.meta.sqlType === 'jsonb' && value !== null) {
		return `${ctx.push(stringifyJson(value))}::text::jsonb`;
	}
	return ctx.push(value);
}

export function writeSet(
	table: AnyTable,
	values: object,
	ctx: ParamCtx,
): string {
	const entries = Object.entries(values).filter(([, v]) => v !== undefined);
	if (entries.length === 0)
		throw new UsageError('set(...) needs at least one value');
	return entries
		.map(
			([key, value]) =>
				`${quote(dbNameOf(table, key))} = ${writeValue(columnOf(table, key), value, ctx)}`,
		)
		.join(', ');
}
