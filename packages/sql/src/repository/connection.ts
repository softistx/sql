import { UsageError } from '../errors';
import type { Expr } from '../query';
import { type AnyTable, metaOf } from '../schema';
import {
	decodeCursor,
	encodeCursor,
	keysetAfter,
	type OrderColumn,
} from './cursor';
import type { Facts } from './facts';
import type { ConnectionOptions } from './types';

type Rec = Record<string, unknown>;

/** What a connection call asks of the database: the order, the cursor's predicate, the page size. */
export interface ConnectionPlan {
	readonly forward: boolean;
	readonly size: number;
	/** The order columns with the primary key appended, as the cursors encode them. */
	readonly columns: readonly OrderColumn[];
	/** The order the query runs in: reversed for a backward page. */
	readonly effective: readonly OrderColumn[];
	readonly keyset: Expr | undefined;
}

function checkArguments(options: ConnectionOptions<AnyTable>): number {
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
	return size;
}

/** Validates the arguments and works out the order, the keyset predicate and the page size. */
export function planConnection<T extends AnyTable>(
	f: Facts,
	table: T,
	order: () => readonly OrderColumn[],
	options: ConnectionOptions<T>,
): ConnectionPlan {
	const size = checkArguments(options);
	const forward = options.first !== undefined;
	const wanted = order();
	const declared = metaOf(table).columns;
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
	const cursor = forward ? options.after : options.before;
	const keyset =
		cursor === undefined
			? undefined
			: keysetAfter(effective, decodeCursor(cursor, columns.length));
	return { forward, size, columns, effective, keyset };
}

/** Turns the rows read (one more than the page) into edges and page info. */
export function connectionPage(
	found: readonly Rec[],
	plan: ConnectionPlan,
	options: Pick<ConnectionOptions<AnyTable>, 'after' | 'before'>,
) {
	const { forward, size, columns } = plan;
	const more = found.length > size;
	const page = found.slice(0, size);
	if (!forward) page.reverse();
	const edges = page.map((node) => ({
		node,
		cursor: encodeCursor(columns.map((c) => node[c.key])),
	}));
	return {
		edges,
		pageInfo: {
			hasNextPage: forward ? more : options.before !== undefined,
			hasPreviousPage: forward ? options.after !== undefined : more,
			startCursor: edges[0]?.cursor ?? null,
			endCursor: edges[edges.length - 1]?.cursor ?? null,
		},
	};
}
