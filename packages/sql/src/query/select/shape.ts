import { z } from 'zod';
import { type AnyTable, ColRef, selectSchema } from '../../schema';
import type { Names } from '../context';
import type { RowShape } from '../run';
import { columnSchema, type Field, type Source } from '../tables';
import { isNested, tablesOf } from './build';
import type { SelectState } from './types';

/** The tables of a select with whether a left join makes them optional. */
export function sourcesOf(s: SelectState): Map<AnyTable, Source> {
	const map = new Map<AnyTable, Source>();
	map.set(s.root, { table: s.root, optional: false });
	for (const j of s.joins) {
		map.set(j.table, { table: j.table, optional: j.kind === 'left' });
	}
	return map;
}

export function fieldSchema(
	field: Field,
	sources: Map<AnyTable, Source>,
): z.ZodType {
	return field instanceof ColRef
		? columnSchema(sources, field)
		: field.schema((ref) => columnSchema(sources, ref));
}

/** How a select's rows are decoded and validated. */
export function selectShape(s: SelectState, names: Names): RowShape {
	const sources = sourcesOf(s);
	if (s.fields) {
		const fields = s.fields;
		return {
			schema: () =>
				z.object(
					Object.fromEntries(
						Object.entries(fields).map(([a, f]) => [
							a,
							fieldSchema(f, sources),
						]),
					),
				),
		};
	}
	if (!isNested(s)) {
		const root = s.root;
		return { schema: () => selectSchema(root) };
	}
	const nameOf = (t: AnyTable): string => names.keyOf(t);
	const optional = new Set(
		s.joins.filter((j) => j.kind === 'left').map((j) => nameOf(j.table)),
	);
	return {
		decode: (row) => {
			const out: Record<string, Record<string, unknown> | null> = {};
			for (const t of tablesOf(s)) out[nameOf(t)] = {};
			for (const [alias, value] of Object.entries(row)) {
				const dot = alias.indexOf('.');
				const target = out[alias.slice(0, dot)];
				if (target) target[alias.slice(dot + 1)] = value;
			}
			for (const name of optional) {
				const group = out[name];
				if (group && Object.values(group).every((v) => v === null))
					out[name] = null;
			}
			return out;
		},
		schema: () =>
			z.object(
				Object.fromEntries(
					tablesOf(s).map((t) => [
						nameOf(t),
						optional.has(nameOf(t))
							? selectSchema(t).nullable()
							: selectSchema(t),
					]),
				),
			),
	};
}
