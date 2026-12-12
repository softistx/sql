import type { AnyColumn } from '../../schema/column';
import {
	normalizeSearch,
	type SearchSpec,
	UNACCENT_FUNCTION,
} from '../../schema/search';
import { literal, quoteIdent, quoteString } from './quote';

/** SQL text of a column's database default; undefined when it is generated in TypeScript. */
export function defaultOf(column: AnyColumn): string | undefined {
	const def = column.meta.default;
	if (def === undefined || def.kind === 'generate') return undefined;
	if (def.kind === 'sql') return def.expression.text;
	return literal(def.value, column.meta.sqlType);
}

/** The expression of a generated search vector, in database column names. */
export function searchExpression(
	spec: SearchSpec,
	table: string,
	dbNames: ReadonlyMap<string, string>,
	known: (key: string) => boolean,
): string {
	const config = `${quoteString(spec.language)}::regconfig`;
	const parts = normalizeSearch(spec, table, known).map(
		({ column, weight }) => {
			const text = `coalesce(${quoteIdent(dbNames.get(column) ?? column)}, '')`;
			const body =
				spec.unaccent === true ? `${UNACCENT_FUNCTION}(${text})` : text;
			const vector = `to_tsvector(${config}, ${body})`;
			return weight === undefined
				? vector
				: `setweight(${vector}, ${quoteString(weight)})`;
		},
	);
	return parts.join(' || ');
}
