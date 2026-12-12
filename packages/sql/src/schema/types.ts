import type { AnyColumn } from './column';
import type { AnyTable, ColumnMap, ColumnsOf } from './table';

type Prettify<T> = { [K in keyof T]: T[K] } & {};

type Out<C extends AnyColumn> = C['phantom']['notNull'] extends true
	? C['phantom']['type']
	: C['phantom']['type'] | null;

type RequiredKeys<C extends ColumnMap> = {
	[K in keyof C]: C[K]['phantom']['notNull'] extends true
		? C[K]['phantom']['hasDefault'] extends true
			? never
			: K
		: never;
}[keyof C];

/** The keys of the primary key columns. */
export type PrimaryKeys<C extends ColumnMap> = {
	[K in keyof C]: C[K]['phantom']['primaryKey'] extends true ? K : never;
}[keyof C];

type GeneratedKeys<C extends ColumnMap> = {
	[K in keyof C]: C[K]['phantom']['generated'] extends true ? K : never;
}[keyof C];

/** What a select returns: every column, nullable ones as `| null`. */
export type Row<T extends AnyTable> = Prettify<{
	[K in keyof ColumnsOf<T>]: Out<ColumnsOf<T>[K]>;
}>;

/** What an insert takes: required = not null without a default. */
export type Insert<T extends AnyTable> = Prettify<
	{ [K in RequiredKeys<ColumnsOf<T>>]: Out<ColumnsOf<T>[K]> } & {
		[K in Exclude<
			keyof ColumnsOf<T>,
			RequiredKeys<ColumnsOf<T>> | GeneratedKeys<ColumnsOf<T>>
		>]?: Out<ColumnsOf<T>[K]> | undefined;
	}
>;

/** What an update takes: every column optional, the primary key excluded. */
export type Update<T extends AnyTable> = Prettify<{
	[K in Exclude<
		keyof ColumnsOf<T>,
		PrimaryKeys<ColumnsOf<T>> | GeneratedKeys<ColumnsOf<T>>
	>]?: Out<ColumnsOf<T>[K]> | undefined;
}>;
