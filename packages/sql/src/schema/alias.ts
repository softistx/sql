import { UsageError } from '../errors';
import { ColRef } from './column';
import { describeTable } from './names';
import {
	type AnyTable,
	type ColumnMap,
	type ColumnsOf,
	metaOf,
	type Table,
	type TableMeta,
	tableMeta,
} from './table';

/** Where an alias keeps the table it stands for and its name. */
export const aliasTag: unique symbol = Symbol('softistx.sql.alias');

/** Type-only: tells the columns of an alias from those of its table. */
declare const aliasedAs: unique symbol;

export interface AliasInfo<N extends string = string> {
	readonly name: N;
	readonly source: AnyTable;
}

/**
 * The column map of an alias: the same keys, each column marked with the alias
 * name. It is its own identity in types, so left joining an alias does not make
 * the table's own columns nullable.
 */
export type AliasedColumns<C extends ColumnMap, N extends string> = {
	readonly [K in keyof C]: C[K] & { readonly [aliasedAs]: N };
};

type TenantOf<T extends AnyTable> =
	T[typeof tableMeta] extends TableMeta<ColumnMap, infer Tn> ? Tn : never;

/** A table under another name in a query, made by `alias`. */
export type Alias<T extends AnyTable, N extends string = string> = Table<
	AliasedColumns<ColumnsOf<T>, N>,
	TenantOf<T>
> & { readonly [aliasTag]: AliasInfo<N> };

/** A table that is not an alias: what writes, `find` and repositories take. */
export type PlainTable = AnyTable & { readonly [aliasTag]?: never };

export const aliasOf = (t: AnyTable): AliasInfo | undefined =>
	(t as { readonly [aliasTag]?: AliasInfo })[aliasTag];

/** PostgreSQL cuts identifiers to 63 bytes. */
const MAX_BYTES = 63;

function checkName(name: string): void {
	const problem =
		name === ''
			? 'is empty'
			: name.includes('.')
				? 'contains a "."'
				: name.includes('\0')
					? 'contains a NUL character'
					: name === '__proto__'
						? 'is reserved'
						: new TextEncoder().encode(name).length > MAX_BYTES
							? `is longer than ${MAX_BYTES} bytes`
							: undefined;
	if (problem !== undefined)
		throw new UsageError(`Alias name ${JSON.stringify(name)} ${problem}`);
}

/** Throws when `t` is an alias: only `select` reads one. */
export function refuseAlias(t: AnyTable, operation: string): void {
	const info = aliasOf(t);
	if (info)
		throw new UsageError(
			`${operation} does not take an alias ("${info.name}"): pass the table itself`,
		);
}

/**
 * The same table under another name, to join a table to itself or twice:
 * `const buyer = alias(customers, 'buyer')`, then `buyer` in `from` or a join
 * and `buyer.id`, `buyer.name`, … wherever a column goes. Whole rows of a join
 * are keyed by the alias name. The name is quoted like any identifier.
 */
export function alias<T extends PlainTable, const N extends string>(
	table: T,
	name: N,
): Alias<T, N> {
	if (aliasOf(table))
		throw new UsageError(
			`alias() takes a table, not the alias of ${describeTable(table)}`,
		);
	checkName(name);
	const meta = metaOf(table);
	const out: Record<string | symbol, unknown> = {};
	for (const key of Object.keys(meta.columns)) {
		const ref = (table as unknown as Record<string, ColRef>)[key] as ColRef;
		out[key] = new ColRef(
			out as unknown as AnyTable,
			key,
			ref.dbName,
			ref.search,
			name,
		);
	}
	out[tableMeta] = meta;
	out[aliasTag] = { name, source: table } satisfies AliasInfo;
	return out as unknown as Alias<T, N>;
}
