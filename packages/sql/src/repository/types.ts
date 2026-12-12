import type { Expr } from '../query';
import type {
	AnyTable,
	ColumnsOf,
	Insert,
	PrimaryKeys,
	Row,
	tableMeta,
	Update,
} from '../schema';

type Prettify<T> = { [K in keyof T]: T[K] } & {};

export type RowKey<T extends AnyTable> = keyof Row<T> & string;

/** A column key, or `[key, direction]`. */
export type RepoOrderBy<T extends AnyTable> =
	| RowKey<T>
	| readonly [RowKey<T>, 'asc' | 'desc'];

/**
 * A condition built with the query builder, or equalities on columns (`null`
 * matches `is null`). A value is never `undefined`: an `undefined` throws
 * `UsageError`, since dropping it would widen the match.
 */
export type Where<T extends AnyTable> =
	| Expr
	| { [K in RowKey<T>]?: Exclude<Row<T>[K], undefined> };

/**
 * The type of a table's primary-key column: what `findById`, `update` and the
 * deletes take. A composite key is `never`: those methods refuse it, use `where`.
 */
export type IdOf<T extends AnyTable> =
	IsUnion<PrimaryKeys<ColumnsOf<T>>> extends true
		? never
		: Row<T>[PrimaryKeys<ColumnsOf<T>> & keyof Row<T>];

/** `true` when `U` has more than one member. */
type IsUnion<U, C = U> = [U] extends [never]
	? false
	: U extends unknown
		? [C] extends [U]
			? false
			: true
		: never;

/** The key of a table's tenant column (`never` when it has none). */
export type TenantOf<T extends AnyTable> = NonNullable<
	T[typeof tableMeta]['tenant']
>;

/** An insert: the tenant column is filled by the scope. */
export type RepoInsert<T extends AnyTable> = Prettify<
	Omit<Insert<T>, TenantOf<T>> & { [K in TenantOf<T>]?: string }
>;

/** The columns a repository stamps itself: a patch never sets them. */
export type ManagedKey<T extends AnyTable> =
	| TenantOf<T>
	| 'deletedAt'
	| 'deletedBy'
	| 'createdAt'
	| 'createdBy'
	| 'updatedAt'
	| 'updatedBy'
	| 'version';

/** A patch: `Update<T>` without the primary key and the managed columns (tenant, soft delete, actors, version). */
export type RepoUpdate<T extends AnyTable> = Prettify<
	Omit<Update<T>, ManagedKey<T>>
>;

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
