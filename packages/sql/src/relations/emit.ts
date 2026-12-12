import { UsageError } from '../errors';
import { type ParamCtx, quote, tableSql } from '../query/context';
import { type Expr, eq } from '../query/expr';
import { refsOf } from '../query/tables';
import {
	type AnyTable,
	ColRef,
	describeTable,
	metaOf,
	tableMeta,
} from '../schema';
import type { RelationDef, RelRecord } from './define';
import { type NodeSpec, specOf } from './spec';

/** Pairs per `jsonb_build_object` call; PostgreSQL caps a call at 100 arguments. */
const CHUNK = 40;

export interface EmitContext {
	readonly params: ParamCtx;
	readonly relationsOf: (table: AnyTable) => RelRecord;
	/** The tenant every tenant table reached is filtered on, when the find is scoped. */
	readonly tenantId?: string | undefined;
	next(): number;
}

/** The table with its columns re-pointed at a query alias, so one table can appear twice. */
export function aliased<T extends AnyTable>(table: T, alias: string): T {
	const meta = metaOf(table);
	const out: Record<string | symbol, unknown> = {};
	for (const [key, ref] of Object.entries(refsOf(table))) {
		out[key] = new ColRef(ref.table, key, ref.dbName, ref.search, alias);
	}
	out[tableMeta] = meta;
	return out as unknown as T;
}

const castText = (sqlType: string): boolean =>
	sqlType === 'bigint' || sqlType === 'numeric';

function objectOf(pairs: readonly string[]): string {
	const chunks: string[] = [];
	for (let i = 0; i < pairs.length; i += CHUNK) {
		chunks.push(`jsonb_build_object(${pairs.slice(i, i + CHUNK).join(', ')})`);
	}
	return chunks.length === 0 ? "'{}'::jsonb" : chunks.join(' || ');
}

export function orderSql(
	table: AnyTable,
	alias: string,
	orderBy: NodeSpec['orderBy'],
) {
	if (!orderBy) return '';
	const columns = metaOf(table).columns;
	const parts: string[] = [];
	for (const [key, direction] of Object.entries(orderBy)) {
		const ref = key in columns ? refsOf(table)[key] : undefined;
		if (!ref) {
			throw new UsageError(
				`Unknown column "${key}" in orderBy of ${describeTable(table)}`,
			);
		}
		if (direction) {
			parts.push(
				`${quote(alias)}.${quote(ref.dbName)} ${direction === 'desc' ? 'desc' : 'asc'}`,
			);
		}
	}
	return parts.length > 0 ? ` order by ${parts.join(', ')}` : '';
}

/** `tenant = id` on a tenant table, nothing on any other (or when `tenantId` is unset). */
export function tenantOf(
	table: AnyTable,
	tenantId: string | undefined,
): Expr | undefined {
	const key = metaOf(table).tenant;
	if (tenantId === undefined || key === undefined) return undefined;
	const ref = refsOf(table)[key];
	return ref === undefined ? undefined : eq(ref, tenantId);
}

export const whereOf = (spec: NodeSpec, table: AnyTable): Expr | undefined => {
	const w = spec.where;
	if (w === undefined) return undefined;
	return typeof w === 'function' ? (w as (t: AnyTable) => Expr)(table) : w;
};

/** The `jsonb` object of one row of `table` at `alias`: its columns, then its asked relations. */
function rowObject(
	table: AnyTable,
	alias: string,
	spec: NodeSpec,
	ctx: EmitContext,
): string {
	const pairs: string[] = [];
	for (const [key, ref] of Object.entries(refsOf(table))) {
		const column = metaOf(table).columns[key];
		const value = `${quote(alias)}.${quote(ref.dbName)}`;
		pairs.push(
			`'${key.replaceAll("'", "''")}'`,
			column && castText(column.meta.sqlType) ? `${value}::text` : value,
		);
	}
	for (const { name, sql } of relationColumns(table, alias, spec, ctx)) {
		pairs.push(`'${name.replaceAll("'", "''")}'`, sql);
	}
	return objectOf(pairs);
}

/** The `(subquery)` of every relation in `spec.with`, by relation name. */
export function relationColumns(
	table: AnyTable,
	alias: string,
	spec: NodeSpec,
	ctx: EmitContext,
): { name: string; sql: string }[] {
	const rels = ctx.relationsOf(table);
	const out: { name: string; sql: string }[] = [];
	for (const [name, asked] of Object.entries(spec.with ?? {})) {
		const rel = rels[name];
		if (!rel) {
			throw new UsageError(
				`Unknown relation "${name}" on table ${describeTable(table)}`,
			);
		}
		out.push({
			name,
			sql: `(${relationSql(rel.def, alias, specOf(asked), ctx)})`,
		});
	}
	return out;
}

function relationSql(
	def: RelationDef,
	parentAlias: string,
	spec: NodeSpec,
	ctx: EmitContext,
): string {
	const n = ctx.next();
	const alias = `r${n}`;
	const target = aliased(def.target, alias);
	const parent = `${quote(parentAlias)}.${quote(def.from.dbName)}`;
	const conditions: string[] = [];
	const scope = (t: AnyTable): void => {
		const tenant = tenantOf(t, ctx.tenantId);
		if (tenant) conditions.push(`(${tenant.build(ctx.params)})`);
	};
	if (def.through) {
		const join = `j${n}`;
		const joined = tenantOf(
			aliased(def.through.from.table, join),
			ctx.tenantId,
		);
		const joinTenant = joined ? ` and ${joined.build(ctx.params)}` : '';
		conditions.push(
			`exists (select 1 from ${tableSql(def.through.from.table, ctx.params)} ${quote(join)} where ${quote(join)}.${quote(def.through.from.dbName)} = ${parent} and ${quote(join)}.${quote(def.through.to.dbName)} = ${quote(alias)}.${quote(def.to.dbName)}${joinTenant})`,
		);
	} else {
		conditions.push(`${quote(alias)}.${quote(def.to.dbName)} = ${parent}`);
	}
	scope(target);
	const extra = whereOf(spec, target);
	if (extra) conditions.push(`(${extra.build(ctx.params)})`);
	const from = `from ${tableSql(def.target, ctx.params)} ${quote(alias)} where ${conditions.join(' and ')}`;
	if (def.kind === 'one') {
		return `select ${rowObject(def.target, alias, spec, ctx)} ${from} limit 1`;
	}
	const order = orderSql(def.target, alias, spec.orderBy);
	const limit =
		spec.limit === undefined ? '' : ` limit ${ctx.params.push(spec.limit)}`;
	return `select coalesce(jsonb_agg(${quote(`${alias}j`)}.${quote('j')}), '[]'::jsonb) from (select ${rowObject(def.target, alias, spec, ctx)} as ${quote('j')} ${from}${order}${limit}) ${quote(`${alias}j`)}`;
}
