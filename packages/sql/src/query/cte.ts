import {
	type AnyTable,
	Column,
	type ColumnMap,
	type Table,
	table,
} from '../schema';
import { registerCte } from './ctes';
import type { SelectQuery } from './select';
import type { Fields } from './tables';

type CteColumns<R> = {
	-readonly [K in keyof R & string]: Column<R[K], true, false, false>;
};

/** A table whose rows are the named columns of a CTE. */
export type CteTable<N extends string, R> = Table<N, CteColumns<R>>;

/**
 * Names a select as a common table expression: `with "name" as (…)`. The result
 * is a table to pass to `from`, `innerJoin` or `leftJoin`; the `with` clause is
 * added to the statement that uses it.
 */
export function cte<
	const N extends string,
	F extends Fields,
	S extends Readonly<Record<string, AnyTable>>,
	Nul extends string,
>(
	name: N,
	query: SelectQuery<F, S, Nul>,
): CteTable<N, SelectQuery<F, S, Nul>['resultType']> {
	const schemas = query.fieldSchemas();
	const columns: Record<string, Column> = {};
	for (const [alias, zod] of Object.entries(schemas)) {
		columns[alias] = new Column(zod, {
			sqlType: 'unknown',
			notNull: true,
			primaryKey: false,
			unique: false,
			default: undefined,
			dbName: alias,
			enumValues: undefined,
			generated: undefined,
			references: undefined,
		});
	}
	const t = table(name, columns as ColumnMap, { dbName: name });
	registerCte(t, {
		name,
		body: (ctx) => query.buildBody(ctx),
		uses: query.tables,
	});
	return t as unknown as CteTable<N, SelectQuery<F, S, Nul>['resultType']>;
}
