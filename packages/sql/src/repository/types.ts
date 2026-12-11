import type { Expr } from '../query';
import type { AnyTable, Insert, Row, tableMeta, Update } from '../schema';

type Prettify<T> = { [K in keyof T]: T[K] } & {};

export type RowKey<T extends AnyTable> = keyof Row<T> & string;

/** A column key, or `[key, direction]`. */
export type RepoOrderBy<T extends AnyTable> =
	| RowKey<T>
	| readonly [RowKey<T>, 'asc' | 'desc'];

/** A condition built with the query builder, or equalities on columns (`null` matches `is null`). */
export type Where<T extends AnyTable> = Expr | Partial<Row<T>>;

/** The key of a table's tenant column (`never` when it has none). */
export type TenantOf<T extends AnyTable> = NonNullable<
	T[typeof tableMeta]['tenant']
>;

/** An insert: the tenant column is filled by the scope. */
export type RepoInsert<T extends AnyTable> = Prettify<
	Omit<Insert<T>, TenantOf<T>> & { [K in TenantOf<T>]?: string }
>;

export type RepoUpdate<T extends AnyTable> = Update<T>;

export interface ReadOptions<T extends AnyTable> {
	readonly where?: Where<T> | undefined;
	/** Include soft-deleted rows (default: hidden). */
	readonly withDeleted?: boolean | undefined;
}

export interface RepoFindOptions<T extends AnyTable> extends ReadOptions<T> {
	readonly orderBy?: readonly RepoOrderBy<T>[] | undefined;
	readonly limit?: number | undefined;
	readonly offset?: number | undefined;
}

export interface UpdateOptions {
	/** Fail with `VersionConflictError` unless the row is at this version. */
	readonly expectedVersion?: number | undefined;
	/** Also update a soft-deleted row. */
	readonly withDeleted?: boolean | undefined;
}

export interface ConnectionOptions<T extends AnyTable> extends ReadOptions<T> {
	/** Forward page: the first `n` rows after `after`. */
	readonly first?: number | undefined;
	readonly after?: string | undefined;
	/** Backward page: the last `n` rows before `before`. */
	readonly last?: number | undefined;
	readonly before?: string | undefined;
	/** Order columns, all not null; the primary key is appended as the tie-breaker. */
	readonly orderBy?: readonly RepoOrderBy<T>[] | undefined;
}

export interface Edge<T extends AnyTable> {
	readonly node: Row<T>;
	readonly cursor: string;
}

export interface PageInfo {
	readonly hasNextPage: boolean;
	readonly hasPreviousPage: boolean;
	readonly startCursor: string | null;
	readonly endCursor: string | null;
}

export interface Connection<T extends AnyTable> {
	readonly edges: readonly Edge<T>[];
	readonly pageInfo: PageInfo;
}

export interface RepositoryOptions {
	/**
	 * The tables a soft delete cascades through: a table of this list with a
	 * soft delete and a foreign key `onDelete: 'cascade'` to this one is
	 * soft-deleted with its parent (and so on down).
	 */
	readonly schema?: readonly AnyTable[] | undefined;
}
