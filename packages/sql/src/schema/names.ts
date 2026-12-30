import { UsageError } from '../errors';
import { aliasOf } from './alias';
import { toSnakeCase } from './naming';
import { type AnyTable, metaOf, tableMeta } from './table';

/** Marks the value `relations()` returns, so a schema object's relation sets are found by kind. */
export const relationSetTag: unique symbol = Symbol('softistx.sql.relations');

/** What `nameTables` needs of a relation set (the typed shape lives in `relations`). */
export interface RelationSetLike {
	readonly [relationSetTag]: true;
	readonly table: AnyTable;
	readonly rels: Readonly<Record<string, unknown>>;
}

/** What a schema object may hold: tables, relation sets, and anything else (ignored). */
export type SchemaObject = Readonly<Record<string, unknown>>;

const isTable = (value: unknown): value is AnyTable =>
	typeof value === 'object' && value !== null && tableMeta in value;

const isRelationSet = (value: unknown): value is RelationSetLike =>
	typeof value === 'object' && value !== null && relationSetTag in value;

/** `(id, name, …)`: a table described by its first column keys, for messages. */
export function describeTable(t: AnyTable): string {
	const keys = Object.keys(metaOf(t).columns);
	return `(${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', …' : ''})`;
}

/** The names a schema object gives its tables, and the relation sets it holds. */
export class SchemaNames {
	constructor(
		private readonly tables: ReadonlyMap<
			AnyTable,
			{ readonly key: string; readonly name: string }
		>,
		readonly relationSets: readonly RelationSetLike[],
	) {}

	has(t: AnyTable): boolean {
		return this.tables.has(t) || metaOf(t).inline;
	}

	/** The database name of a table; throws when the schema object does not hold it. */
	nameOf(t: AnyTable): string {
		const aliased = aliasOf(t);
		if (aliased) return this.nameOf(aliased.source);
		const meta = metaOf(t);
		if (meta.inline && meta.explicitName !== undefined)
			return meta.explicitName;
		const found = this.tables.get(t);
		if (!found)
			throw new UsageError(
				`Table ${describeTable(t)} is not in this db's schema: export it from the schema module`,
			);
		return found.name;
	}

	/** The key of a table in select-all results: its schema key, or its alias. */
	keyOf(t: AnyTable): string {
		const aliased = aliasOf(t);
		if (aliased) {
			this.keyOf(aliased.source);
			return aliased.name;
		}
		const meta = metaOf(t);
		if (meta.inline && meta.explicitName !== undefined)
			return meta.explicitName;
		const found = this.tables.get(t);
		if (!found)
			throw new UsageError(
				`Table ${describeTable(t)} is not in this db's schema: export it from the schema module`,
			);
		return found.key;
	}

	/** Every table with its key and database name. */
	entries(): readonly { table: AnyTable; key: string; name: string }[] {
		return [...this.tables].map(([table, v]) => ({ table, ...v }));
	}

	/** The relations declared on a table, merged over every set that targets it. */
	relationsOf(t: AnyTable): Readonly<Record<string, unknown>> {
		const out: Record<string, unknown> = {};
		for (const set of this.relationSets)
			if (set.table === t) Object.assign(out, set.rels);
		return out;
	}
}

/**
 * Names the tables of a schema object (usually `import * as schema`): a table
 * is `options.name` when given, else the snake_case of its key. Relation sets
 * are collected by kind; other values are ignored. Tables are never mutated.
 */
export function nameTables(schema: SchemaObject): SchemaNames {
	const tables = new Map<AnyTable, { key: string; name: string }>();
	const byName = new Map<string, AnyTable>();
	const sets: RelationSetLike[] = [];
	for (const [key, value] of Object.entries(schema)) {
		if (isRelationSet(value)) {
			sets.push(value);
			continue;
		}
		if (!isTable(value) || aliasOf(value)) continue;
		const known = tables.get(value);
		if (known)
			throw new UsageError(
				`Table ${describeTable(value)} is exported under two names, "${known.key}" and "${key}": export it once.`,
			);
		const name = metaOf(value).explicitName ?? toSnakeCase(key);
		const other = byName.get(name);
		if (other)
			throw new UsageError(
				`Two tables are named "${name}": ${describeTable(other)} and ${describeTable(value)}. Give one a \`name\` option or another key.`,
			);
		tables.set(value, { key, name });
		byName.set(name, value);
	}
	return new SchemaNames(tables, sets);
}
