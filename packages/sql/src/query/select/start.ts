import type { AnyTable } from '../../schema';
import type { KeyIn } from '../identity';
import type { Runtime } from '../run';
import type { Fields } from '../tables';
import { SelectQuery } from './query';

export class SelectStart<F extends Fields | undefined, Sch> {
	constructor(
		private readonly fields: F,
		private readonly runtime: Runtime,
	) {}

	from<T extends AnyTable>(
		table: T,
	): SelectQuery<F, Sch, { [N in KeyIn<Sch, T>]: T }, never> {
		return new SelectQuery(
			{
				fields: this.fields,
				root: table,
				joins: [],
				where: [],
				groupBy: [],
				having: [],
				order: [],
				limit: undefined,
				offset: undefined,
				distinct: false,
				withs: [],
			},
			this.runtime,
		);
	}
}
