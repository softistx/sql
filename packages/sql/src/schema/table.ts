import { type AnyColumn, ColRef } from './column';
import type { IndexDefinition } from './indexes';
import { toSnakeCase } from './naming';

export type ColumnMap = Readonly<Record<string, AnyColumn>>;

/** Table metadata lives behind this symbol so only columns complete on a table. */
export const tableMeta: unique symbol = Symbol('softistx.sql.table');

export interface TableMeta<
	N extends string = string,
	C extends ColumnMap = ColumnMap,
> {
	readonly name: N;
	readonly dbName: string;
	readonly columns: C;
	readonly indexes: readonly IndexDefinition[];
}

export type ColumnRefs<N extends string, C extends ColumnMap> = {
	readonly [K in keyof C & string]: ColRef<
		N,
		K,
		C[K]['phantom']['type'],
		C[K]['phantom']['notNull']
	>;
};

/** A table: its columns as references, its metadata behind `tableMeta`. */
export type Table<
	N extends string = string,
	C extends ColumnMap = ColumnMap,
> = ColumnRefs<N, C> & { readonly [tableMeta]: TableMeta<N, C> };

export type AnyTable = { readonly [tableMeta]: TableMeta };

export type ColumnsOf<T extends AnyTable> = T[typeof tableMeta]['columns'];

export interface TableOptions<N extends string, C extends ColumnMap> {
	/** Overrides the database table name (the default is snake_case of the name). */
	readonly dbName?: string;
	readonly indexes?: (columns: ColumnRefs<N, C>) => readonly IndexDefinition[];
}

export function table<const N extends string, const C extends ColumnMap>(
	name: N,
	columns: C,
	options: TableOptions<N, C> = {},
): Table<N, C> {
	const dbTable = options.dbName ?? toSnakeCase(name);
	const refs: Record<string, ColRef> = {};
	for (const [key, column] of Object.entries(columns)) {
		refs[key] = new ColRef(
			name,
			key,
			dbTable,
			column.meta.dbName ?? toSnakeCase(key),
		);
	}
	const typedRefs = refs as ColumnRefs<N, C>;
	const meta: TableMeta<N, C> = {
		name,
		dbName: dbTable,
		columns,
		indexes: options.indexes?.(typedRefs) ?? [],
	};
	return Object.assign(refs, { [tableMeta]: meta }) as unknown as Table<N, C>;
}

export const metaOf = <T extends AnyTable>(t: T): T[typeof tableMeta] =>
	t[tableMeta];
