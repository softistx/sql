import { z } from 'zod';
import { UsageError } from '../errors';
import {
	type AnyColumn,
	type AnyTable,
	type ColRef,
	type ColumnsOf,
	describeTable,
	type Insert,
	metaOf,
	type Row,
	selectSchema,
	type Update,
} from '../schema';
import {
	type Buildable,
	type Compiled,
	compile,
	type ParamCtx,
	qualified,
	quote,
	tableSql,
} from './context';
import { collectCtes, writeWith } from './ctes';
import { Expr } from './expr';
import { type RowShape, Runnable, type Runtime, runCount } from './run';
import type { Picked } from './select';
import { refsOf } from './tables';

type ColumnsOfTable<T extends AnyTable> = Readonly<
	Record<string, ColRef<ColumnsOf<T>, string, unknown, boolean>>
>;

/** Values for `set`: a value, or an expression such as `excluded(col)`. */
export type SetValues<T extends AnyTable> = {
	[K in keyof Update<T>]: Update<T>[K] | Expr;
};

function columnOf(t: AnyTable, key: string): AnyColumn {
	const column = metaOf(t).columns[key];
	if (!column)
		throw new UsageError(`"${key}" is not a column of ${describeTable(t)}`);
	return column;
}

const dbNameOf = (t: AnyTable, key: string): string =>
	columnOf(t, key).meta.dbName ?? (refsOf(t)[key] as ColRef).dbName;

/**
 * Writes one value: an expression inline, a JSON value as `$n::text::jsonb`
 * (stringified here, so a string, a number or a boolean is stored as itself and
 * a JSON-looking string stays a string), the rest as a parameter.
 */
function writeValue(column: AnyColumn, value: unknown, ctx: ParamCtx): string {
	if (value instanceof Expr) return value.build(ctx);
	if (column.meta.sqlType === 'jsonb' && value !== null) {
		return `${ctx.push(JSON.stringify(value))}::text::jsonb`;
	}
	return ctx.push(value);
}

abstract class Mutation<T extends AnyTable>
	implements Buildable, PromiseLike<{ count: number }>
{
	protected constructor(
		protected readonly runtime: Runtime,
		protected readonly table: T,
		protected readonly withs: readonly AnyTable[],
	) {}

	protected abstract buildCore(ctx: ParamCtx): string;
	protected abstract readonly usedTables: readonly AnyTable[];

	build(ctx: ParamCtx): string {
		const defs = collectCtes([...this.usedTables, ...this.withs]);
		return writeWith(defs, ctx) + this.buildCore(ctx);
	}

	toSQL(): Compiled {
		return compile(this, this.runtime.names);
	}

	/** Runs the statement and reports the number of rows it affected. */
	count(): Promise<{ count: number }> {
		return runCount(this, this.runtime);
	}

	/** Awaiting a mutation runs it and gives the number of rows it affected. */
	// biome-ignore lint/suspicious/noThenProperty: builders are thenable on purpose: awaiting one runs it
	then<A = { count: number }, B = never>(
		onFulfilled?: ((value: { count: number }) => A | PromiseLike<A>) | null,
		onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		return this.count().then(onFulfilled, onRejected);
	}

	/** Returns every column of the affected rows. */
	returning(): ReturningQuery<Row<T>>;
	/** Returns the named columns of the affected rows. */
	returning<const F extends ColumnsOfTable<T>>(
		fields: F,
	): ReturningQuery<Picked<F, never>>;
	returning(
		fields?: Readonly<Record<string, ColRef>>,
	): ReturningQuery<Record<string, unknown>> {
		return new ReturningQuery(this.runtime, this, this.table, fields);
	}
}

/** A mutation with a `returning` clause: it yields rows like a select. */
export class ReturningQuery<R> extends Runnable<R> {
	constructor(
		runtime: Runtime,
		private readonly mutation: Buildable,
		private readonly table: AnyTable,
		private readonly fields: Readonly<Record<string, ColRef>> | undefined,
	) {
		super(runtime);
	}

	build(ctx: ParamCtx): string {
		const list = this.fields
			? Object.entries(this.fields).map(
					([alias, ref]) => `${qualified(ref, ctx)} as ${quote(alias)}`,
				)
			: Object.entries(refsOf(this.table)).map(
					([key, ref]) => `${qualified(ref, ctx)} as ${quote(key)}`,
				);
		return `${this.mutation.build(ctx)} returning ${list.join(', ')}`;
	}

	protected shape(): RowShape {
		const table = this.table;
		const fields = this.fields;
		if (!fields) return { write: true, schema: () => selectSchema(table) };
		return {
			write: true,
			schema: () =>
				z.object(
					Object.fromEntries(
						Object.entries(fields).map(([alias, ref]) => {
							const column = columnOf(table, ref.key);
							return [
								alias,
								column.meta.notNull ? column.zod : column.zod.nullable(),
							];
						}),
					),
				),
		};
	}
}

export interface ConflictUpdate<T extends AnyTable> {
	readonly target: readonly ColRef[];
	readonly set: SetValues<T>;
	readonly where?: Expr | undefined;
}

type Conflict<T extends AnyTable> =
	| { readonly kind: 'nothing'; readonly target: readonly ColRef[] | undefined }
	| ({ readonly kind: 'update' } & ConflictUpdate<T>);

export class InsertQuery<T extends AnyTable> extends Mutation<T> {
	constructor(
		runtime: Runtime,
		table: T,
		withs: readonly AnyTable[] = [],
		private readonly rows: readonly Record<string, unknown>[] = [],
		private readonly conflict: Conflict<T> | undefined = undefined,
	) {
		super(runtime, table, withs);
	}

	protected get usedTables(): readonly AnyTable[] {
		return [this.table];
	}

	/** One row, or many in one statement. Absent columns take their default. */
	values(rows: Insert<T> | readonly Insert<T>[]): InsertQuery<T> {
		const list = (Array.isArray(rows) ? rows : [rows]) as readonly Record<
			string,
			unknown
		>[];
		return new InsertQuery(
			this.runtime,
			this.table,
			this.withs,
			list,
			this.conflict,
		);
	}

	with(...ctes: AnyTable[]): InsertQuery<T> {
		return new InsertQuery(
			this.runtime,
			this.table,
			[...this.withs, ...ctes],
			this.rows,
			this.conflict,
		);
	}

	/** `on conflict do nothing`, optionally on a target of columns. */
	onConflictDoNothing(target?: readonly ColRef[]): InsertQuery<T> {
		return new InsertQuery(this.runtime, this.table, this.withs, this.rows, {
			kind: 'nothing',
			target,
		});
	}

	/** An upsert: on conflict on `target`, update with `set` (use `excluded(col)` for the proposed value). */
	onConflictDoUpdate(options: ConflictUpdate<T>): InsertQuery<T> {
		return new InsertQuery(this.runtime, this.table, this.withs, this.rows, {
			kind: 'update',
			...options,
		});
	}

	protected buildCore(ctx: ParamCtx): string {
		if (this.rows.length === 0)
			throw new UsageError('insert needs values(...)');
		const columns = metaOf(this.table).columns;
		const keys = Object.keys(columns).filter((key) => {
			const def = columnOf(this.table, key).meta.default;
			if (def && (def.kind === 'generate' || def.kind === 'value')) return true;
			return this.rows.some((row) => row[key] !== undefined);
		});
		for (const row of this.rows) {
			for (const key of Object.keys(row)) columnOf(this.table, key);
		}
		const tuples = this.rows.map((row) => {
			const cells = keys.map((key) => {
				const column = columnOf(this.table, key);
				const value = row[key];
				if (value !== undefined) return writeValue(column, value, ctx);
				const def = column.meta.default;
				if (def?.kind === 'generate')
					return writeValue(column, def.generate(), ctx);
				if (def?.kind === 'value') return writeValue(column, def.value, ctx);
				return 'default';
			});
			return `(${cells.join(', ')})`;
		});
		let text = `insert into ${tableSql(this.table, ctx)} (${keys.map((k) => quote(dbNameOf(this.table, k))).join(', ')}) values ${tuples.join(', ')}`;
		const conflict = this.conflict;
		if (conflict) {
			const target = conflict.target?.length
				? ` (${conflict.target.map((c) => quote(c.dbName)).join(', ')})`
				: '';
			if (conflict.kind === 'nothing') {
				text += ` on conflict${target} do nothing`;
			} else {
				text += ` on conflict${target} do update set ${writeSet(this.table, conflict.set, ctx)}`;
				if (conflict.where) text += ` where ${conflict.where.build(ctx)}`;
			}
		}
		return text;
	}
}

function writeSet(table: AnyTable, values: object, ctx: ParamCtx): string {
	const entries = Object.entries(values).filter(([, v]) => v !== undefined);
	if (entries.length === 0)
		throw new UsageError('set(...) needs at least one value');
	return entries
		.map(
			([key, value]) =>
				`${quote(dbNameOf(table, key))} = ${writeValue(columnOf(table, key), value, ctx)}`,
		)
		.join(', ');
}

function writeWhere(
	conditions: readonly Expr[],
	all: boolean,
	verb: string,
	ctx: ParamCtx,
): string {
	const narrowing = conditions.filter((c) => !c.matchesAll);
	if (narrowing.length === 0) {
		if (!all)
			throw new UsageError(
				`${verb} without where would touch every row: add where(...) or everyRow()`,
			);
		return '';
	}
	return ` where ${narrowing.map((c) => `(${c.build(ctx)})`).join(' and ')}`;
}

interface Filtered {
	readonly conditions: readonly Expr[];
	readonly everyRow: boolean;
}

export class UpdateQuery<T extends AnyTable> extends Mutation<T> {
	constructor(
		runtime: Runtime,
		table: T,
		withs: readonly AnyTable[] = [],
		private readonly values: object = {},
		private readonly filter: Filtered = { conditions: [], everyRow: false },
	) {
		super(runtime, table, withs);
	}

	protected get usedTables(): readonly AnyTable[] {
		return [this.table];
	}

	set(values: SetValues<T>): UpdateQuery<T> {
		return new UpdateQuery(
			this.runtime,
			this.table,
			this.withs,
			values,
			this.filter,
		);
	}

	/** Several calls are joined with `and`. */
	where(condition: Expr): UpdateQuery<T> {
		return new UpdateQuery(this.runtime, this.table, this.withs, this.values, {
			...this.filter,
			conditions: [...this.filter.conditions, condition],
		});
	}

	/** Confirms the update targets every row (a statement without where is refused otherwise). */
	everyRow(): UpdateQuery<T> {
		return new UpdateQuery(this.runtime, this.table, this.withs, this.values, {
			...this.filter,
			everyRow: true,
		});
	}

	with(...ctes: AnyTable[]): UpdateQuery<T> {
		return new UpdateQuery(
			this.runtime,
			this.table,
			[...this.withs, ...ctes],
			this.values,
			this.filter,
		);
	}

	protected buildCore(ctx: ParamCtx): string {
		const set = writeSet(this.table, this.values, ctx);
		return `update ${tableSql(this.table, ctx)} set ${set}${writeWhere(this.filter.conditions, this.filter.everyRow, 'update', ctx)}`;
	}
}

export class DeleteQuery<T extends AnyTable> extends Mutation<T> {
	constructor(
		runtime: Runtime,
		table: T,
		withs: readonly AnyTable[] = [],
		private readonly filter: Filtered = { conditions: [], everyRow: false },
	) {
		super(runtime, table, withs);
	}

	protected get usedTables(): readonly AnyTable[] {
		return [this.table];
	}

	where(condition: Expr): DeleteQuery<T> {
		return new DeleteQuery(this.runtime, this.table, this.withs, {
			...this.filter,
			conditions: [...this.filter.conditions, condition],
		});
	}

	/** Confirms the delete targets every row. */
	everyRow(): DeleteQuery<T> {
		return new DeleteQuery(this.runtime, this.table, this.withs, {
			...this.filter,
			everyRow: true,
		});
	}

	with(...ctes: AnyTable[]): DeleteQuery<T> {
		return new DeleteQuery(
			this.runtime,
			this.table,
			[...this.withs, ...ctes],
			this.filter,
		);
	}

	protected buildCore(ctx: ParamCtx): string {
		return `delete from ${tableSql(this.table, ctx)}${writeWhere(this.filter.conditions, this.filter.everyRow, 'delete', ctx)}`;
	}
}
