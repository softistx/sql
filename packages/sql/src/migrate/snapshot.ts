import { UsageError } from '../errors';
import {
	type AnyTable,
	type ColRef,
	metaOf,
	nameTables,
	type SchemaNames,
	type SchemaObject,
} from '../schema';
import type { AnyColumn } from '../schema/column';
import {
	normalizeSearch,
	type SearchSpec,
	UNACCENT_FUNCTION,
} from '../schema/search';

export interface ColumnSnapshot {
	readonly name: string;
	readonly type: string;
	readonly notNull: boolean;
	/** SQL text of the database default; absent when the default is generated in TypeScript. */
	readonly default?: string;
	/** SQL of a stored generated column's expression. */
	readonly generated?: string;
}

export interface UniqueSnapshot {
	readonly name: string;
	readonly columns: readonly string[];
}

export interface IndexSnapshot {
	readonly name: string;
	readonly columns: readonly string[];
	readonly unique: boolean;
	readonly where?: string;
	/** The access method when not btree (`gin`…). */
	readonly method?: string;
}

export interface ForeignKeySnapshot {
	readonly name: string;
	readonly columns: readonly string[];
	readonly refTable: string;
	readonly refColumns: readonly string[];
	readonly onDelete: string;
	readonly onUpdate: string;
}

export interface CheckSnapshot {
	readonly name: string;
	readonly expression: string;
}

/** Row-level security on a tenant column: rows are visible when it equals `app.tenant`. */
export interface RowSecuritySnapshot {
	readonly column: string;
	/** The SQL type of the column, the policy casts the setting to it. */
	readonly type: string;
}

export interface TableSnapshot {
	readonly name: string;
	readonly columns: readonly ColumnSnapshot[];
	readonly primaryKey: readonly string[];
	readonly uniques: readonly UniqueSnapshot[];
	readonly indexes: readonly IndexSnapshot[];
	readonly foreignKeys: readonly ForeignKeySnapshot[];
	readonly checks: readonly CheckSnapshot[];
	/** Present for a tenant table; absent in snapshots written before. */
	readonly rowSecurity?: RowSecuritySnapshot;
}

/** A JSON description of the schema: what the last migration left in the database. */
export interface Snapshot {
	readonly version: 1;
	readonly tables: readonly TableSnapshot[];
	/** Database features the tables need, e.g. `unaccent`; absent when none. */
	readonly features?: readonly SnapshotFeature[];
}

export type SnapshotFeature = 'unaccent' | 'tenant-guard';

export const emptySnapshot: Snapshot = { version: 1, tables: [] };

/** Quotes an SQL identifier. */
export const quoteIdent = (name: string): string =>
	`"${name.replaceAll('"', '""')}"`;

const quoteString = (value: string): string =>
	`'${value.replaceAll("'", "''")}'`;

function literal(value: unknown, sqlType: string): string {
	if (typeof value === 'string' && sqlType !== 'jsonb')
		return quoteString(value);
	if (typeof value === 'number' || typeof value === 'bigint')
		return String(value);
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (value instanceof Date) return quoteString(value.toISOString());
	return `${quoteString(JSON.stringify(value))}::jsonb`;
}

function defaultOf(column: AnyColumn): string | undefined {
	const def = column.meta.default;
	if (def === undefined || def.kind === 'generate') return undefined;
	if (def.kind === 'sql') return def.expression.text;
	return literal(def.value, column.meta.sqlType);
}

/** The expression of a generated search vector, in database column names. */
function searchExpression(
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

type Reference = NonNullable<AnyColumn['meta']['references']>;

/** A column's foreign key, and the index it gets unless an existing one already leads with it. */
function referenceOf(
	ref: Reference,
	schema: SchemaNames,
	name: string,
	colName: string,
	led: boolean,
): { foreignKey: ForeignKeySnapshot; index?: IndexSnapshot } {
	const target = ref.target();
	const foreignKey: ForeignKeySnapshot = {
		name: `${name}_${colName}_fkey`,
		columns: [colName],
		refTable: schema.nameOf(target.table),
		refColumns: [target.dbName],
		onDelete: ref.options.onDelete ?? 'no action',
		onUpdate: ref.options.onUpdate ?? 'no action',
	};
	if (ref.options.index === false || led) return { foreignKey };
	return {
		foreignKey,
		index: {
			name: `${name}_${colName}_idx`,
			columns: [colName],
			unique: false,
		},
	};
}

/** The table's declared indexes, then those its references and search columns call for. */
function tableIndexes(
	meta: ReturnType<typeof metaOf>,
	name: string,
	referenceIndexes: readonly IndexSnapshot[],
	searchIndexes: readonly IndexSnapshot[],
): IndexSnapshot[] {
	const indexes: IndexSnapshot[] = meta.indexes.map((ix) => {
		const cols = ix.columns.map((c) => c.dbName);
		return {
			name: ix.name ?? `${name}_${cols.join('_')}_${ix.unique ? 'key' : 'idx'}`,
			columns: cols,
			unique: ix.unique,
			...(ix.where === undefined ? {} : { where: ix.where.text }),
			...(ix.method === undefined || ix.method === 'btree'
				? {}
				: { method: ix.method }),
		};
	});
	indexes.push(...referenceIndexes, ...searchIndexes);
	return indexes;
}

/** The tenant policy of a tenant table. */
function rowSecurityOf(
	meta: ReturnType<typeof metaOf>,
	tenantColumn: string | undefined,
): { rowSecurity?: RowSecuritySnapshot } {
	if (meta.tenant === undefined || tenantColumn === undefined) return {};
	return {
		rowSecurity: {
			column: tenantColumn,
			type: meta.columns[meta.tenant]?.meta.sqlType ?? 'uuid',
		},
	};
}

function snapshotTable(t: AnyTable, schema: SchemaNames): TableSnapshot {
	const meta = metaOf(t);
	const name = schema.nameOf(t);
	const names = new Map<string, string>();
	const columns: ColumnSnapshot[] = [];
	const primaryKey: string[] = [];
	const uniques: UniqueSnapshot[] = [];
	const foreignKeys: ForeignKeySnapshot[] = [];
	const referenceIndexes: IndexSnapshot[] = [];
	const checks: CheckSnapshot[] = [];
	for (const [key, ref] of Object.entries(t)) {
		if (meta.columns[key] !== undefined) names.set(key, (ref as ColRef).dbName);
	}
	const searchIndexes: IndexSnapshot[] = [];
	for (const [key, column] of Object.entries(meta.columns)) {
		const colName = names.get(key) ?? key;
		const def = defaultOf(column);
		const generated =
			column.meta.generated === undefined
				? undefined
				: searchExpression(
						column.meta.generated,
						name,
						names,
						(source) => meta.columns[source]?.meta.generated === undefined,
					);
		if (generated !== undefined)
			searchIndexes.push({
				name: `${name}_${colName}_idx`,
				columns: [colName],
				unique: false,
				method: 'gin',
			});
		columns.push({
			name: colName,
			type: column.meta.sqlType,
			notNull: column.meta.notNull,
			...(def === undefined ? {} : { default: def }),
			...(generated === undefined ? {} : { generated }),
		});
		if (column.meta.primaryKey) primaryKey.push(colName);
		if (column.meta.unique)
			uniques.push({ name: `${name}_${colName}_key`, columns: [colName] });
		const ref = column.meta.references;
		if (ref !== undefined) {
			const led =
				column.meta.primaryKey ||
				column.meta.unique ||
				meta.indexes.some((ix) => ix.columns[0]?.dbName === colName);
			const { foreignKey, index } = referenceOf(
				ref,
				schema,
				name,
				colName,
				led,
			);
			foreignKeys.push(foreignKey);
			if (index) referenceIndexes.push(index);
		}
		if (column.meta.enumValues !== undefined) {
			const values = column.meta.enumValues.map(quoteString).join(', ');
			checks.push({
				name: `${name}_${colName}_check`,
				expression: `${quoteIdent(colName)} in (${values})`,
			});
		}
	}
	const indexes = tableIndexes(meta, name, referenceIndexes, searchIndexes);
	const tenantColumn =
		meta.tenant === undefined ? undefined : names.get(meta.tenant);
	return {
		name,
		columns,
		primaryKey,
		uniques,
		indexes,
		foreignKeys,
		checks,
		...rowSecurityOf(meta, tenantColumn),
	};
}

/**
 * Describes the tables of a schema object (usually `import * as schema`),
 * named as `createDb` names them. Tables are sorted by name; the output is deterministic.
 */
export function snapshotOf(schema: SchemaObject): Snapshot {
	const names = nameTables(schema);
	const described = names.entries().map((e) => snapshotTable(e.table, names));
	described.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	const needsUnaccent = described.some((t) =>
		t.columns.some((c) => c.generated?.includes(`${UNACCENT_FUNCTION}(`)),
	);
	const needsTenantGuard = described.some((t) => t.rowSecurity !== undefined);
	const features: SnapshotFeature[] = [
		...(needsUnaccent ? (['unaccent'] as const) : []),
		...(needsTenantGuard ? (['tenant-guard'] as const) : []),
	];
	return {
		version: 1,
		tables: described,
		...(features.length > 0 ? { features } : {}),
	};
}

export const serializeSnapshot = (snapshot: Snapshot): string =>
	`${JSON.stringify(snapshot, null, 2)}\n`;

export function parseSnapshot(text: string): Snapshot {
	const value = JSON.parse(text) as Snapshot;
	if (value.version !== 1)
		throw new UsageError(
			`Unsupported snapshot version ${String(value.version)}`,
		);
	return value;
}
