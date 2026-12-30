import { UsageError } from '../../errors';
import type { AnyTable } from '../../schema';
import { ColRef } from '../../schema';
import { aliasOf } from '../../schema/alias';
import { type ParamCtx, qualified, quote, tableSql } from '../context';
import { refsOf } from '../tables';
import type { SelectState } from './types';

/** The tables a select reads: its root, then the joined ones. */
export const tablesOf = (s: SelectState): readonly AnyTable[] => [
	s.root,
	...s.joins.map((j) => j.table),
];

/** A select of whole rows over joins: each table's columns are aliased `<table>.<column>`. */
export const isNested = (s: SelectState): boolean =>
	s.fields === undefined && s.joins.length > 0;

/**
 * Refuses two references a query could not tell apart: the same name in SQL,
 * or, in a select of whole rows over joins, the same key in the result.
 */
function checkNames(s: SelectState, ctx: ParamCtx): void {
	const names = new Set<string>();
	const keys = new Set<string>();
	for (const t of tablesOf(s)) {
		const name = aliasOf(t)?.name ?? ctx.names.nameOf(t);
		if (names.has(name))
			throw new UsageError(
				`Two tables are named "${name}" in this query: give one an alias`,
			);
		names.add(name);
		if (!isNested(s)) continue;
		const key = ctx.names.keyOf(t);
		if (keys.has(key))
			throw new UsageError(
				`Two tables have the key "${key}" in this query's rows: use another alias name`,
			);
		keys.add(key);
	}
}

function writeList(s: SelectState, ctx: ParamCtx): string {
	const fields = s.fields;
	if (fields) {
		return Object.entries(fields)
			.map(
				([alias, f]) =>
					`${f instanceof ColRef ? qualified(f, ctx) : f.build(ctx)} as ${quote(alias)}`,
			)
			.join(', ');
	}
	const cols: string[] = [];
	for (const t of tablesOf(s)) {
		for (const [key, ref] of Object.entries(refsOf(t))) {
			const alias = isNested(s) ? `${ctx.names.keyOf(t)}.${key}` : key;
			cols.push(`${qualified(ref, ctx)} as ${quote(alias)}`);
		}
	}
	return cols.join(', ');
}

/** The query without its `with` prefix (a CTE body). */
export function buildSelectBody(s: SelectState, ctx: ParamCtx): string {
	checkNames(s, ctx);
	const parts: string[] = [];
	parts.push(`select ${s.distinct ? 'distinct ' : ''}${writeList(s, ctx)}`);
	parts.push(`from ${tableSql(s.root, ctx)}`);
	for (const j of s.joins) {
		parts.push(
			`${j.kind} join ${tableSql(j.table, ctx)} on ${j.on.build(ctx)}`,
		);
	}
	if (s.where.length > 0) {
		parts.push(
			`where ${s.where.map((w) => `(${w.build(ctx)})`).join(' and ')}`,
		);
	}
	if (s.groupBy.length > 0) {
		parts.push(
			`group by ${s.groupBy.map((c) => qualified(c, ctx)).join(', ')}`,
		);
	}
	if (s.having.length > 0) {
		parts.push(
			`having ${s.having.map((h) => `(${h.build(ctx)})`).join(' and ')}`,
		);
	}
	if (s.order.length > 0) {
		parts.push(
			`order by ${s.order.map((o) => `${o.by instanceof ColRef ? qualified(o.by, ctx) : o.by.build(ctx)} ${o.direction}`).join(', ')}`,
		);
	}
	if (s.limit !== undefined) parts.push(`limit ${ctx.push(s.limit)}`);
	if (s.offset !== undefined) parts.push(`offset ${ctx.push(s.offset)}`);
	return parts.join(' ');
}
