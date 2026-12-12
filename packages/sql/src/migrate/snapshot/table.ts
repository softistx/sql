import { UsageError } from '../../errors';
import {
	type AnyTable,
	type ColRef,
	metaOf,
	type SchemaNames,
} from '../../schema';
import type { AnyColumn } from '../../schema/column';
import { defaultOf, searchExpression } from './columns';
import { quoteIdent, quoteString } from './quote';
import type {
	CheckSnapshot,
	ColumnSnapshot,
	ForeignKeySnapshot,
	IndexSnapshot,
	RowSecuritySnapshot,
	TableSnapshot,
	UniqueSnapshot,
} from './types';

type Meta = ReturnType<typeof metaOf>;
type Reference = NonNullable<AnyColumn['meta']['references']>;

/** `<table>_pkey` is the first name derived from a table and must fit the 63 bytes PostgreSQL keeps. */
const MAX_TABLE_NAME_BYTES = 58;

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
	meta: Meta,
	name: string,
	derived: readonly IndexSnapshot[],
): IndexSnapshot[] {
	const declared: IndexSnapshot[] = meta.indexes.map((ix) => {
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
	return [...declared, ...derived];
}

/** The tenant policy of a tenant table. */
function rowSecurityOf(
	meta: Meta,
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

/** Database column names by key. */
function dbNamesOf(t: AnyTable, meta: Meta): Map<string, string> {
	const names = new Map<string, string>();
	for (const [key, ref] of Object.entries(t)) {
		if (meta.columns[key] !== undefined) names.set(key, (ref as ColRef).dbName);
	}
	return names;
}

/** What one column adds to its table: the column, its generated expression and the objects named after it. */
interface ColumnParts {
	column: ColumnSnapshot;
	unique?: UniqueSnapshot;
	foreignKey?: ForeignKeySnapshot;
	referenceIndex?: IndexSnapshot;
	searchIndex?: IndexSnapshot;
	check?: CheckSnapshot;
}

function columnParts(
	key: string,
	column: AnyColumn,
	meta: Meta,
	table: string,
	names: ReadonlyMap<string, string>,
	schema: SchemaNames,
): ColumnParts {
	const colName = names.get(key) ?? key;
	const def = defaultOf(column);
	const generated =
		column.meta.generated === undefined
			? undefined
			: searchExpression(
					column.meta.generated,
					table,
					names,
					(source) => meta.columns[source]?.meta.generated === undefined,
				);
	const parts: ColumnParts = {
		column: {
			name: colName,
			type: column.meta.sqlType,
			notNull: column.meta.notNull,
			...(def === undefined ? {} : { default: def }),
			...(generated === undefined ? {} : { generated }),
		},
	};
	if (generated !== undefined)
		parts.searchIndex = {
			name: `${table}_${colName}_idx`,
			columns: [colName],
			unique: false,
			method: 'gin',
		};
	if (column.meta.unique)
		parts.unique = { name: `${table}_${colName}_key`, columns: [colName] };
	const ref = column.meta.references;
	if (ref !== undefined) {
		const led =
			column.meta.primaryKey ||
			column.meta.unique ||
			meta.indexes.some((ix) => ix.columns[0]?.dbName === colName);
		const { foreignKey, index } = referenceOf(ref, schema, table, colName, led);
		parts.foreignKey = foreignKey;
		if (index) parts.referenceIndex = index;
	}
	if (column.meta.enumValues !== undefined) {
		const values = column.meta.enumValues.map(quoteString).join(', ');
		parts.check = {
			name: `${table}_${colName}_check`,
			expression: `${quoteIdent(colName)} in (${values})`,
		};
	}
	return parts;
}

export function snapshotTable(t: AnyTable, schema: SchemaNames): TableSnapshot {
	const meta = metaOf(t);
	const name = schema.nameOf(t);
	if (Buffer.byteLength(name) > MAX_TABLE_NAME_BYTES)
		throw new UsageError(
			`Table name "${name}" is ${Buffer.byteLength(name)} bytes: PostgreSQL keeps 63 bytes of an identifier, and the primary key's name (<table>_pkey) needs 5 of them, so a table name is at most ${MAX_TABLE_NAME_BYTES} bytes. Shorten it.`,
		);
	const names = dbNamesOf(t, meta);
	const all = Object.entries(meta.columns).map(([key, column]) => ({
		column,
		parts: columnParts(key, column, meta, name, names, schema),
	}));
	const pick = <K extends keyof ColumnParts>(key: K) =>
		all.flatMap(({ parts }) => (parts[key] ? [parts[key]] : []));
	const tenantColumn =
		meta.tenant === undefined ? undefined : names.get(meta.tenant);
	return {
		name,
		columns: pick('column') as ColumnSnapshot[],
		primaryKey: all.flatMap(({ column, parts }) =>
			column.meta.primaryKey ? [parts.column.name] : [],
		),
		uniques: pick('unique') as UniqueSnapshot[],
		indexes: tableIndexes(meta, name, [
			...(pick('referenceIndex') as IndexSnapshot[]),
			...(pick('searchIndex') as IndexSnapshot[]),
		]),
		foreignKeys: pick('foreignKey') as ForeignKeySnapshot[],
		checks: pick('check') as CheckSnapshot[],
		...rowSecurityOf(meta, tenantColumn),
	};
}
