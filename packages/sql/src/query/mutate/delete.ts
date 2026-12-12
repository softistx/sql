import type { AnyTable } from '../../schema';
import { type ParamCtx, tableSql } from '../context';
import type { Expr } from '../expr';
import type { Runtime } from '../run';
import { Mutation } from './base';
import { type Filtered, writeWhere } from './where';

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
