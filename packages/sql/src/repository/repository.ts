import { ScopeError, UsageError, VersionConflictError } from '../errors';
import {
	and,
	type DeleteQuery,
	Expr,
	eq,
	type InsertQuery,
	isNotNull,
	isNull,
	type SchemaShape,
	type SelectStart,
	type UpdateQuery,
} from '../query';
import {
	type AnyTable,
	type ColRef,
	metaOf,
	type Row,
	type SchemaNames,
} from '../schema';
import { cascade } from './cascade';
import {
	decodeCursor,
	encodeCursor,
	keysetAfter,
	type OrderColumn,
} from './cursor';
import { type Facts, factsOf, managedKeys, touch } from './facts';
import { isNested, type TenantTx, withTenant } from './tenant';
import type {
	Connection,
	ConnectionOptions,
	IdOf,
	ReadOptions,
	RepoFindOptions,
	RepoInsert,
	RepoOrderBy,
	RepoUpdate,
	UpdateOptions,
	Where,
} from './types';

interface Scope {
	readonly tenantId?: string | undefined;
	readonly actor?: string | undefined;
	readonly unscoped: boolean;
}

type Rec = Record<string, unknown>;

/** The part of a select the repository chains, without the table's row types. */
interface Chain {
	orderBy(ref: ColRef, dir: 'asc' | 'desc'): Chain;
	limit(count: number): Chain;
	offset(count: number): Chain;
	all(): Promise<unknown[]>;
}

/** The operations a repository uses, on a db or a transaction. */
export interface RepoOps {
	readonly names: SchemaNames;
	select(): SelectStart<undefined, SchemaShape>;
	insert<T extends AnyTable>(table: T): InsertQuery<T>;
	update<T extends AnyTable>(table: T): UpdateQuery<T>;
	delete<T extends AnyTable>(table: T): DeleteQuery<T>;
}

export interface RepoTx extends RepoOps, TenantTx {}

/** What a repository runs on: a db (or a transaction, where it opens a savepoint). */
export interface RepoHost extends RepoOps {
	transaction<V>(fn: (tx: RepoTx) => Promise<V>): Promise<V>;
}

/**
 * Typed access to one table. A tenant table needs `scoped(tenantId)` (or an
 * explicit `unscoped()`): every call then runs in a transaction that sets
 * `app.tenant` for the row-level security policy, and adds the tenant
 * predicate in code as well.
 */
export class Repository<T extends AnyTable> {
	private readonly f: Facts;

	constructor(
		private readonly db: RepoHost,
		readonly table: T,
		private readonly scope: Scope = { unscoped: false },
	) {
		this.f = factsOf(table, db.names.nameOf(table));
	}

	private with(scope: Scope): Repository<T> {
		return new Repository(this.db, this.table, scope);
	}

	/** Every call is limited to one tenant; `actor` fills createdBy, updatedBy and deletedBy. */
	scoped(tenantId: string, actor?: string): Repository<T> {
		if (this.f.tenant === undefined)
			throw new ScopeError(`${this.f.name} is not a tenant table`);
		if (tenantId === '') throw new ScopeError('scoped() needs a tenant id');
		return this.with({ tenantId, actor, unscoped: false });
	}

	/**
	 * Explicitly outside any tenant: no predicate and no `app.tenant`. Row-level
	 * security still applies to the connection's role; use it with a role that
	 * bypasses it (a system job), or on tables without a tenant.
	 */
	unscoped(actor?: string): Repository<T> {
		return this.with({ actor, unscoped: true });
	}

	/** The same scope with another actor. */
	withActor(actor: string | undefined): Repository<T> {
		return this.with({ ...this.scope, actor });
	}

	/**
	 * Runs `fn` on the db. A tenant table opens a transaction to set
	 * `app.tenant`; `atomic` opens one too for a call of several statements
	 * (a conflict check, a cascade). A single statement on a table without a
	 * tenant runs on the db directly.
	 */
	private async exec<R>(
		fn: (ex: RepoOps) => Promise<R>,
		atomic = false,
	): Promise<R> {
		const tenantId = this.scope.tenantId;
		if (
			this.f.tenant !== undefined &&
			tenantId === undefined &&
			!this.scope.unscoped
		)
			throw new ScopeError(
				`${this.f.name} is a tenant table: use scoped(tenantId), or unscoped() on purpose`,
			);
		if (!atomic && (this.f.tenant === undefined || tenantId === undefined))
			return fn(this.db);
		return this.db.transaction(async (tx) => {
			if (this.f.tenant === undefined || tenantId === undefined) return fn(tx);
			return withTenant(tx, tenantId, isNested(this.db), () => fn(tx));
		});
	}

	private tenantPredicate(): Expr | undefined {
		const tenantId = this.scope.tenantId;
		if (this.f.tenant === undefined || tenantId === undefined) return undefined;
		return eq(this.f.ref(this.f.tenant), tenantId);
	}

	private visible(withDeleted: boolean | undefined): Expr | undefined {
		return and(
			this.tenantPredicate(),
			this.f.softDelete && !withDeleted
				? isNull(this.f.ref('deletedAt'))
				: undefined,
		);
	}

	private condition(where: Where<T> | undefined): Expr | undefined {
		if (where === undefined) return undefined;
		if (where instanceof Expr) return where;
		return and(
			...Object.entries(where as Rec).map(([key, value]) => {
				if (value === undefined)
					throw new UsageError(
						`${this.f.name}: where.${key} is undefined, which would match any row: pass null for "is null", or leave the key out`,
					);
				return eq(this.f.ref(key), value as never);
			}),
		);
	}

	private order(
		orderBy: readonly RepoOrderBy<T>[] | undefined,
	): { key: string; ref: ColRef; dir: 'asc' | 'desc' }[] {
		return (orderBy ?? []).map((o) => {
			const [key, dir] = typeof o === 'string' ? [o, 'asc' as const] : o;
			return { key, ref: this.f.ref(key), dir };
		});
	}

	private rows(
		ex: RepoOps,
		where: Expr | undefined,
		order: readonly OrderColumn[] = [],
		limit?: number,
		offset?: number,
	): Promise<Row<T>[]> {
		let q = ex.select().from(this.table).where(and(where)) as unknown as Chain;
		for (const o of order) q = q.orderBy(o.ref, o.dir);
		if (limit !== undefined) q = q.limit(limit);
		if (offset !== undefined) q = q.offset(offset);
		return q.all() as unknown as Promise<Row<T>[]>;
	}

	findById(
		id: IdOf<T>,
		options: ReadOptions<T> = {},
	): Promise<Row<T> | undefined> {
		return this.exec(async (ex) => {
			const [row] = await this.rows(
				ex,
				and(
					eq(this.f.ref(this.f.pk), id as never),
					this.visible(options.withDeleted),
					this.condition(options.where),
				),
				[],
				1,
			);
			return row;
		});
	}

	findOne(
		where: Where<T>,
		options: Omit<ReadOptions<T>, 'where'> = {},
	): Promise<Row<T> | undefined> {
		return this.exec(async (ex) => {
			const [row] = await this.rows(
				ex,
				and(this.visible(options.withDeleted), this.condition(where)),
				[],
				1,
			);
			return row;
		});
	}

	find(options: RepoFindOptions<T> = {}): Promise<Row<T>[]> {
		return this.exec((ex) =>
			this.rows(
				ex,
				and(this.visible(options.withDeleted), this.condition(options.where)),
				this.order(options.orderBy),
				options.limit,
				options.offset,
			),
		);
	}

	private prepare(values: Rec, at: Date): Rec {
		const row: Rec = { ...values };
		const f = this.f;
		if (f.tenant !== undefined && this.scope.tenantId !== undefined) {
			const given = row[f.tenant];
			if (given !== undefined && given !== this.scope.tenantId)
				throw new ScopeError(
					`${f.name}: ${f.tenant} ${String(given)} is not the scoped tenant`,
				);
			row[f.tenant] = this.scope.tenantId;
		}
		if (f.actors && this.scope.actor !== undefined) {
			row['createdBy'] ??= this.scope.actor;
			row['updatedBy'] ??= this.scope.actor;
		}
		if (f.timestamps) {
			row['createdAt'] ??= at;
			row['updatedAt'] ??= at;
		}
		return row;
	}

	async insert(values: RepoInsert<T>): Promise<Row<T>> {
		const [row] = await this.insertMany([values]);
		return row as Row<T>;
	}

	insertMany(values: readonly RepoInsert<T>[]): Promise<Row<T>[]> {
		if (values.length === 0) return Promise.resolve([]);
		const at = new Date();
		const rows = values.map((v) => this.prepare(v as Rec, at));
		return this.exec(
			(ex) =>
				ex
					.insert(this.table)
					.values(rows as never)
					.returning()
					.all() as unknown as Promise<Row<T>[]>,
		);
	}

	/**
	 * Updates a row and bumps its version. With `expectedVersion`, a row at
	 * another version raises `VersionConflictError`. Returns `undefined` when
	 * no visible row has this id.
	 */
	async update(
		id: IdOf<T>,
		patch: RepoUpdate<T>,
		options: UpdateOptions = {},
	): Promise<Row<T> | undefined> {
		const f = this.f;
		for (const key of Object.keys(patch))
			if (managedKeys(f).includes(key))
				throw new UsageError(
					`${f.name}.${key} is managed: update cannot set it`,
				);
		if (options.expectedVersion !== undefined && !f.versioned)
			throw new UsageError(`${f.name} has no version: add version: true`);
		return this.exec(async (ex) => {
			const set = { ...patch, ...touch(f, this.scope.actor, new Date()) };
			const rows = (await ex
				.update(this.table)
				.set(set as never)
				.where(
					and(
						eq(f.ref(f.pk), id as never),
						this.visible(options.withDeleted),
						options.expectedVersion === undefined
							? undefined
							: eq(f.ref('version'), options.expectedVersion as never),
					),
				)
				.returning()
				.all()) as unknown as Row<T>[];
			const [row] = rows;
			if (row !== undefined || options.expectedVersion === undefined)
				return row;
			const [current] = await this.rows(
				ex,
				and(eq(f.ref(f.pk), id as never), this.visible(options.withDeleted)),
				[],
				1,
			);
			if (current === undefined) return undefined;
			throw new VersionConflictError(
				f.name,
				id,
				options.expectedVersion,
				(current as Rec)['version'] as number,
			);
		}, true);
	}

	/** Marks the row deleted, and the rows below it through cascading keys. */
	softDelete(id: IdOf<T>): Promise<Row<T> | undefined> {
		const f = this.f;
		if (!f.softDelete)
			throw new UsageError(
				`${f.name} has no soft delete: add softDelete: true`,
			);
		return this.exec(async (ex) => {
			const at = new Date();
			const set: Rec = {
				deletedAt: at,
				...(this.scope.actor === undefined
					? {}
					: { deletedBy: this.scope.actor }),
				...touch(f, this.scope.actor, at),
			};
			const [row] = (await ex
				.update(this.table)
				.set(set as never)
				.where(and(eq(f.ref(f.pk), id as never), this.visible(false)))
				.returning()
				.all()) as unknown as Row<T>[];
			if (row === undefined) return undefined;
			await cascade(this.cascadeContext(ex, at), this.table, [id], false);
			return row;
		}, true);
	}

	/** Brings a soft-deleted row back, with the children deleted by the same call. */
	restore(id: IdOf<T>): Promise<Row<T> | undefined> {
		const f = this.f;
		if (!f.softDelete)
			throw new UsageError(
				`${f.name} has no soft delete: add softDelete: true`,
			);
		return this.exec(async (ex) => {
			const [before] = await this.rows(
				ex,
				and(
					eq(f.ref(f.pk), id as never),
					this.visible(true),
					isNotNull(f.ref('deletedAt')),
				),
				[],
				1,
			);
			if (before === undefined) return undefined;
			const at = (before as Rec)['deletedAt'] as Date;
			const set: Rec = {
				deletedAt: null,
				deletedBy: null,
				...touch(f, this.scope.actor, new Date()),
			};
			const [row] = (await ex
				.update(this.table)
				.set(set as never)
				.where(and(eq(f.ref(f.pk), id as never), this.visible(true)))
				.returning()
				.all()) as unknown as Row<T>[];
			await cascade(this.cascadeContext(ex, at), this.table, [id], true);
			return row;
		}, true);
	}

	/** Removes the row for good (soft-deleted ones too); the database applies its cascades. */
	hardDelete(id: IdOf<T>): Promise<boolean> {
		const f = this.f;
		return this.exec(async (ex) => {
			const rows = await ex
				.delete(this.table)
				.where(and(eq(f.ref(f.pk), id as never), this.visible(true)))
				.returning({ id: f.ref(f.pk) as never })
				.all();
			return rows.length > 0;
		});
	}

	private cascadeContext(ex: RepoOps, at: Date) {
		return {
			ex,
			actor: this.scope.actor,
			tenantId: this.scope.tenantId,
			at,
		};
	}

	/** A Relay-style page: opaque cursors over the order columns and the primary key. */
	async connection(options: ConnectionOptions<T>): Promise<Connection<T>> {
		const { first, last, after, before } = options;
		if ((first === undefined) === (last === undefined))
			throw new UsageError('connection needs exactly one of first and last');
		if (first !== undefined && before !== undefined)
			throw new UsageError('first goes with after, not before');
		if (last !== undefined && after !== undefined)
			throw new UsageError('last goes with before, not after');
		const size = (first ?? last) as number;
		if (!Number.isInteger(size) || size < 0)
			throw new UsageError('first and last are non-negative integers');
		const forward = first !== undefined;
		const f = this.f;
		const wanted = this.order(options.orderBy);
		const declared = metaOf(this.table).columns;
		for (const o of wanted)
			if (declared[o.key]?.meta.notNull !== true)
				throw new UsageError(
					`${f.name}.${o.key} is nullable: a connection orders by not null columns`,
				);
		const columns: OrderColumn[] = [...wanted];
		if (!columns.some((c) => c.key === f.pk))
			columns.push({
				key: f.pk,
				ref: f.ref(f.pk),
				dir: columns[columns.length - 1]?.dir ?? 'asc',
			});
		const effective = columns.map((c) => ({
			...c,
			dir: forward
				? c.dir
				: c.dir === 'asc'
					? ('desc' as const)
					: ('asc' as const),
		}));
		const cursor = forward ? after : before;
		const keyset =
			cursor === undefined
				? undefined
				: keysetAfter(effective, decodeCursor(cursor, columns.length));
		return this.exec(async (ex) => {
			const found = await this.rows(
				ex,
				and(
					this.visible(options.withDeleted),
					this.condition(options.where),
					keyset,
				),
				effective,
				size + 1,
			);
			const more = found.length > size;
			const page = found.slice(0, size);
			if (!forward) page.reverse();
			const edges = page.map((node) => ({
				node,
				cursor: encodeCursor(columns.map((c) => (node as Rec)[c.key])),
			}));
			return {
				edges,
				pageInfo: {
					hasNextPage: forward ? more : before !== undefined,
					hasPreviousPage: forward ? after !== undefined : more,
					startCursor: edges[0]?.cursor ?? null,
					endCursor: edges[edges.length - 1]?.cursor ?? null,
				},
			};
		});
	}
}
