import { UsageError } from '../errors';
import {
	type AnyColumn,
	ColRef,
	type Column,
	integer,
	text,
	timestamptz,
} from './column';
import { now } from './defaults';
import type { IndexDefinition } from './indexes';
import { toSnakeCase } from './naming';
import { normalizeSearch } from './search';

export type ColumnMap = Readonly<Record<string, AnyColumn>>;

/** Table metadata lives behind this symbol so only columns complete on a table. */
export const tableMeta: unique symbol = Symbol('softistx.sql.table');

export interface TableMeta<
	C extends ColumnMap = ColumnMap,
	Tn extends string = string,
> {
	/** The `name` option: forces the database name instead of the schema key's snake_case. */
	readonly explicitName: string | undefined;
	/** A common table expression's table: its name is `explicitName`, no schema holds it. */
	readonly inline: boolean;
	readonly columns: C;
	readonly indexes: readonly IndexDefinition[];
	/** The key of the tenant column: the table is row-level secured on it. */
	readonly tenant: Tn | undefined;
	/** `deletedAt` and `deletedBy` exist and repositories hide deleted rows. */
	readonly softDelete: boolean;
	/** `createdAt` and `updatedAt` exist (`timestamps`, implied by `actors`). */
	readonly timestamps: boolean;
	/** `createdBy` and `updatedBy` exist, on top of the timestamps. */
	readonly actors: boolean;
	/** An integer `version` exists, bumped by every repository update. */
	readonly versioned: boolean;
}

/**
 * The column references of a table. Their type carries the whole column map
 * `C`: that is the identity of a table in types (two tables declared with
 * identical column maps share one identity).
 */
export type ColumnRefs<C extends ColumnMap> = {
	readonly [K in keyof C & string]: ColRef<
		C,
		K,
		C[K]['phantom']['type'],
		C[K]['phantom']['notNull']
	>;
};

/** A table: its columns as references, its metadata behind `tableMeta`. */
export type Table<
	C extends ColumnMap = ColumnMap,
	Tn extends string = string,
> = ColumnRefs<C> & { readonly [tableMeta]: TableMeta<C, Tn> };

export type AnyTable = { readonly [tableMeta]: TableMeta };

export type ColumnsOf<T extends AnyTable> = T[typeof tableMeta]['columns'];

export interface TableOptions<C extends ColumnMap> {
	/**
	 * Forces the database table name. Without it the name is the snake_case of
	 * the key the table is exported under from the schema module.
	 */
	readonly name?: string;
	readonly indexes?: (columns: ColumnRefs<C>) => readonly IndexDefinition[];
	/**
	 * The key of a declared uuid column holding the tenant: the table gets
	 * row-level security on it (the migration diff emits it) and repositories
	 * demand a `scoped(tenantId)`.
	 */
	readonly tenant?: keyof C & string;
	/** Adds `deletedAt` and `deletedBy`; repositories soft delete and hide deleted rows. */
	readonly softDelete?: boolean;
	/** Adds `createdAt` and `updatedAt` (not null, default `now()` to the millisecond), filled by repositories. */
	readonly timestamps?: boolean;
	/** Implies `timestamps` and adds `createdBy` and `updatedBy`, filled by repositories. */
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
	(O extends { timestamps: true } | { actors: true }
		? { readonly createdAt: CreatedAt; readonly updatedAt: CreatedAt }
		: unknown) &
	(O extends { actors: true }
		? { readonly createdBy: Actor; readonly updatedBy: Actor }
		: unknown) &
	(O extends { version: true }
		? { readonly version: Column<number, true, true, false> }
		: unknown);

type TenantKey<O> = O extends { tenant: infer K extends string } ? K : never;

function optionColumns(options: {
	softDelete?: boolean | undefined;
	timestamps?: boolean | undefined;
	actors?: boolean | undefined;
	version?: boolean | undefined;
}): Record<string, AnyColumn> {
	const added: Record<string, AnyColumn> = {};
	if (options.softDelete) {
		added['deletedAt'] = timestamptz() as AnyColumn;
		added['deletedBy'] = text() as AnyColumn;
	}
	if (options.timestamps || options.actors) {
		added['createdAt'] = timestamptz().notNull().default(now()) as AnyColumn;
		added['updatedAt'] = timestamptz().notNull().default(now()) as AnyColumn;
	}
	if (options.actors) {
		added['createdBy'] = text() as AnyColumn;
		added['updatedBy'] = text() as AnyColumn;
	}
	if (options.version) {
		added['version'] = integer().notNull().default(1) as AnyColumn;
	}
	return added;
}

/**
 * Declares a table. It has no name of its own: the schema object that exports
 * it names it (`nameTables`), from its key or from `options.name`.
 */
export function table<
	const C extends ColumnMap,
	const O extends TableOptions<C> = TableOptions<C>,
>(
	declared: C,
	options: O = {} as O,
): Table<C & OptionColumns<O>, TenantKey<O>> {
	return build(
		declared,
		options as unknown as TableOptions<ColumnMap>,
		undefined,
	) as unknown as Table<C & OptionColumns<O>, TenantKey<O>>;
}

/** A table for a common table expression: named by its definition, held by no schema. */
export function inlineTable(name: string, columns: ColumnMap): AnyTable {
	return build(columns, { name }, name);
}

function build(
	declared: ColumnMap,
	options: TableOptions<ColumnMap>,
	inline: string | undefined,
): AnyTable {
	const label = options.name ?? 'a table';
	const added = optionColumns(options);
	for (const key of Object.keys(added))
		if (key in declared)
			throw new UsageError(
				`Column "${key}" of ${label} is added by a table option: remove it from the columns.`,
			);
	if (options.tenant !== undefined && !(options.tenant in declared))
		throw new UsageError(
			`Tenant column "${options.tenant}" of ${label} is missing.`,
		);
	const columns: ColumnMap = { ...declared, ...added };
	// The refs live on the object that becomes the table, so none is rewritten later.
	const holder: Record<string, ColRef> = {};
	const table = holder as unknown as AnyTable;
	for (const [key, column] of Object.entries(columns)) {
		const generated = column.meta.generated;
		if (generated !== undefined)
			normalizeSearch(generated, label, (source) => {
				const found = columns[source];
				return found !== undefined && found.meta.generated === undefined;
			});
		holder[key] = new ColRef(
			table,
			key,
			column.meta.dbName ?? toSnakeCase(key),
			generated === undefined
				? undefined
				: {
						language: generated.language,
						unaccent: generated.unaccent === true,
					},
		);
	}
	const meta: TableMeta = {
		explicitName: options.name,
		inline: inline !== undefined,
		columns,
		indexes: options.indexes?.(holder as ColumnRefs<ColumnMap>) ?? [],
		tenant: options.tenant,
		softDelete: options.softDelete === true,
		timestamps: options.timestamps === true || options.actors === true,
		actors: options.actors === true,
		versioned: options.version === true,
	};
	return Object.assign(holder, { [tableMeta]: meta }) as unknown as AnyTable;
}

export const metaOf = <T extends AnyTable>(t: T): T[typeof tableMeta] =>
	t[tableMeta];
