import { UsageError } from '../../errors';
import { type AnyTable, type ColRef, type Insert, metaOf } from '../../schema';
import { type ParamCtx, quote, tableSql } from '../context';
import type { Expr } from '../expr';
import type { Runtime } from '../run';
import { Mutation } from './base';
import {
	columnOf,
	dbNameOf,
	type SetValues,
	writeSet,
	writeValue,
} from './values';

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
