import {
	type AnyColumn,
	ColRef,
	type Column,
	integer,
	text,
	timestamptz,
} from './column';
import { sqlExpr } from './defaults';
import type { IndexDefinition } from './indexes';
import { toSnakeCase } from './naming';
import { normalizeSearch } from './search';

export type ColumnMap = Readonly<Record<string, AnyColumn>>;

/** Table metadata lives behind this symbol so only columns complete on a table. */
export const tableMeta: unique symbol = Symbol('softistx.sql.table');

export interface TableMeta<
	N extends string = string,
	C extends ColumnMap = ColumnMap,
	Tn extends string = string,
> {
	readonly name: N;
	readonly dbName: string;
	readonly columns: C;
	readonly indexes: readonly IndexDefinition[];
	/** The key of the tenant column: the table is row-level secured on it. */
	readonly tenant: Tn | undefined;
	/** `deletedAt` and `deletedBy` exist and repositories hide deleted rows. */
	readonly softDelete: boolean;
	/** `createdAt`, `updatedAt`, `createdBy` and `updatedBy` exist. */
	readonly actors: boolean;
	/** An integer `version` exists, bumped by every repository update. */
	readonly versioned: boolean;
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
	Tn extends string = string,
> = ColumnRefs<N, C> & { readonly [tableMeta]: TableMeta<N, C, Tn> };

export type AnyTable = { readonly [tableMeta]: TableMeta };

export type ColumnsOf<T extends AnyTable> = T[typeof tableMeta]['columns'];

export interface TableOptions<N extends string, C extends ColumnMap> {
	/** Overrides the database table name (the default is snake_case of the name). */
	readonly dbName?: string;
	readonly indexes?: (columns: ColumnRefs<N, C>) => readonly IndexDefinition[];
	/**
	 * The key of a declared uuid column holding the tenant: the table gets
	 * row-level security on it (the migration diff emits it) and repositories
	 * demand a `scoped(tenantId)`.
	 */
	readonly tenant?: keyof C & string;
	/** Adds `deletedAt` and `deletedBy`; repositories soft delete and hide deleted rows. */
	readonly softDelete?: boolean;
	/** Adds `createdAt`, `updatedAt`, `createdBy` and `updatedBy`, filled by repositories. */
	readonly actors?: boolean;
	/** Adds an integer `version` (1 on insert), bumped by every repository update. */
	readonly version?: boolean;
}

type CreatedAt = Column<Date, true, true, false>;
type Actor = Column<string, false, false, false>;

/** The columns the table options add. */
export type OptionColumns<O> = (O extends { softDelete: true }
	? {
			readonly deletedAt: Column<Date, false, false, false>;
			readonly deletedBy: Actor;
		}
	: unknown) &
	(O extends { actors: true }
		? {
				readonly createdAt: CreatedAt;
				readonly updatedAt: CreatedAt;
				readonly createdBy: Actor;
				readonly updatedBy: Actor;
			}
		: unknown) &
	(O extends { version: true }
		? { readonly version: Column<number, true, true, false> }
		: unknown);

type TenantKey<O> = O extends { tenant: infer K extends string } ? K : never;

/** Milliseconds, as JavaScript dates hold: cursors over these columns compare exactly. */
const nowMs = () => sqlExpr(`date_trunc('milliseconds', now())`);

function optionColumns(options: {
	softDelete?: boolean | undefined;
	actors?: boolean | undefined;
	version?: boolean | undefined;
}): Record<string, AnyColumn> {
	const added: Record<string, AnyColumn> = {};
	if (options.softDelete) {
		added['deletedAt'] = timestamptz() as AnyColumn;
		added['deletedBy'] = text() as AnyColumn;
	}
	if (options.actors) {
		added['createdAt'] = timestamptz().notNull().default(nowMs()) as AnyColumn;
		added['updatedAt'] = timestamptz().notNull().default(nowMs()) as AnyColumn;
		added['createdBy'] = text() as AnyColumn;
		added['updatedBy'] = text() as AnyColumn;
	}
	if (options.version) {
		added['version'] = integer().notNull().default(1) as AnyColumn;
	}
	return added;
}

export function table<
	const N extends string,
	const C extends ColumnMap,
	const O extends TableOptions<N, C> = TableOptions<N, C>,
>(
	name: N,
	declared: C,
	options: O = {} as O,
): Table<N, C & OptionColumns<O>, TenantKey<O>> {
	const added = optionColumns(options);
	for (const key of Object.keys(added))
		if (key in declared)
			throw new Error(
				`Column "${key}" of ${name} is added by a table option: remove it from the columns.`,
			);
	if (options.tenant !== undefined && !(options.tenant in declared))
		throw new Error(`Tenant column "${options.tenant}" of ${name} is missing.`);
	const columns = { ...declared, ...added } as C & OptionColumns<O>;
	const dbTable = options.dbName ?? toSnakeCase(name);
	const refs: Record<string, ColRef> = {};
	for (const [key, column] of Object.entries(columns)) {
		const generated = column.meta.generated;
		if (generated !== undefined)
			normalizeSearch(generated, name, (source) => {
				const found = columns[source];
				return found !== undefined && found.meta.generated === undefined;
			});
		refs[key] = new ColRef(
			name,
			key,
			dbTable,
			column.meta.dbName ?? toSnakeCase(key),
			generated === undefined
				? undefined
				: {
						language: generated.language,
						unaccent: generated.unaccent === true,
					},
		);
	}
	const typedRefs = refs as ColumnRefs<N, C>;
	const meta: TableMeta<N, C & OptionColumns<O>, TenantKey<O>> = {
		name,
		dbName: dbTable,
		columns,
		indexes: options.indexes?.(typedRefs) ?? [],
		tenant: options.tenant as TenantKey<O> | undefined,
		softDelete: options.softDelete === true,
		actors: options.actors === true,
		versioned: options.version === true,
	};
	return Object.assign(refs, { [tableMeta]: meta }) as unknown as Table<
		N,
		C & OptionColumns<O>,
		TenantKey<O>
	>;
}

export const metaOf = <T extends AnyTable>(t: T): T[typeof tableMeta] =>
	t[tableMeta];
