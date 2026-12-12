import type { AnyTable } from '../../schema';
import { type ParamCtx, tableSql } from '../context';
import type { Expr } from '../expr';
import type { Runtime } from '../run';
import { Mutation } from './base';
import { type SetValues, writeSet } from './values';
import { type Filtered, writeWhere } from './where';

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
