import { z } from 'zod';
import { type AnyTable, metaOf } from '../schema';
import type { RelRecord } from './define';
import { type NodeSpec, specOf } from './spec';

type Json = Record<string, unknown>;

const parse = (value: unknown): unknown =>
	typeof value === 'string' ? JSON.parse(value) : value;

/** A column read back from a `jsonb` row: timestamps become dates, bigints are rebuilt from text. */
function column(sqlType: string, value: unknown): unknown {
	if (value === null || value === undefined) return null;
	if (sqlType === 'timestamptz' && typeof value === 'string')
		return new Date(value);
	if (
		sqlType === 'bigint' &&
		(typeof value === 'string' || typeof value === 'number')
	)
		return BigInt(value);
	return value;
}

function decodeNested(
	table: AnyTable,
	value: unknown,
	spec: NodeSpec,
	relationsOf: (t: AnyTable) => RelRecord,
): Json | null {
	if (value === null || value === undefined) return null;
	const raw = value as Json;
	const out: Json = {};
	for (const [key, col] of Object.entries(metaOf(table).columns)) {
		out[key] = column(col.meta.sqlType, raw[key]);
	}
	attach(table, raw, out, spec, relationsOf, false);
	return out;
}

function attach(
	table: AnyTable,
	raw: Json,
	out: Json,
	spec: NodeSpec,
	relationsOf: (t: AnyTable) => RelRecord,
	parseText: boolean,
): void {
	const rels = relationsOf(table);
	for (const [name, asked] of Object.entries(spec.with ?? {})) {
		const rel = rels[name];
		if (!rel) continue;
		const sub = specOf(asked);
		const value = parseText ? parse(raw[name]) : raw[name];
		out[name] =
			rel.def.kind === 'many'
				? ((value as unknown[] | null) ?? []).map((v) =>
						decodeNested(rel.def.target, v, sub, relationsOf),
					)
				: decodeNested(rel.def.target, value, sub, relationsOf);
	}
}

/** Decodes one root row: its own columns came typed from the driver, relations arrive as `jsonb`. */
export function decodeRoot(
	table: AnyTable,
	row: Json,
	spec: NodeSpec,
	relationsOf: (t: AnyTable) => RelRecord,
): Json {
	const out: Json = { ...row };
	attach(table, row, out, spec, relationsOf, true);
	return out;
}

/** The Zod schema of a result row: columns, then each asked relation. */
export function resultSchema(
	table: AnyTable,
	spec: NodeSpec,
	relationsOf: (t: AnyTable) => RelRecord,
): z.ZodType {
	const shape: Record<string, z.ZodType> = {};
	for (const [key, col] of Object.entries(metaOf(table).columns)) {
		shape[key] = col.meta.notNull ? col.zod : col.zod.nullable();
	}
	const rels = relationsOf(table);
	for (const [name, asked] of Object.entries(spec.with ?? {})) {
		const rel = rels[name];
		if (!rel) continue;
		const inner = resultSchema(rel.def.target, specOf(asked), relationsOf);
		shape[name] =
			rel.def.kind === 'many'
				? z.array(inner)
				: isNullableFk(rel.def.from, table)
					? inner.nullable()
					: inner;
	}
	return z.object(shape);
}

const isNullableFk = (from: { key: string }, table: AnyTable): boolean =>
	!metaOf(table).columns[from.key]?.meta.notNull;
