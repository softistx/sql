import type { Expr } from '../query/expr';
import type { AnyTable } from '../schema';

/** What a relation (or the root) was asked for, untyped: the typed layer checks it. */
export interface NodeSpec {
	readonly with?: Readonly<Record<string, true | NodeSpec>> | undefined;
	readonly where?: Expr | ((table: never) => Expr) | undefined;
	readonly orderBy?:
		| Readonly<Record<string, 'asc' | 'desc' | undefined>>
		| undefined;
	readonly limit?: number | undefined;
	readonly offset?: number | undefined;
}

export interface FindSpec extends NodeSpec {
	readonly table: AnyTable;
	/** Adds `tenant = tenantId` to the root and to every related tenant table. */
	readonly tenantId?: string | undefined;
}

export const specOf = (value: true | NodeSpec): NodeSpec =>
	value === true ? {} : value;
