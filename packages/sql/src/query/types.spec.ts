import { describe, expectTypeOf, test } from 'bun:test';
import type { Db, Executor, Tx } from '../connection/types';
import { avg, count, cte, eq, excluded, gt, inArray, max, sum } from '../index';
import type { Insert, Row } from '../schema';
import * as fixtures from './fixtures';
import { customers, orderLines, orders } from './fixtures';
import type { InsertQuery } from './mutate';
import { recorder } from './recorder';

const { db } = recorder(fixtures);

type HasAny<T, D extends readonly 1[] = []> = 0 extends 1 & T
	? true
	: D['length'] extends 5
		? false
		: T extends Date | bigint
			? false
			: T extends readonly (infer U)[]
				? HasAny<U, [...D, 1]>
				: T extends object
					? true extends { [K in keyof T]: HasAny<T[K], [...D, 1]> }[keyof T]
						? true
						: false
					: false;

describe('query types (checked by bun check)', () => {
	test('select all: one table is flat, joins are keyed by the schema key', () => {
		const flat = db.select().from(orders);
		expectTypeOf(flat.resultType).toEqualTypeOf<Row<typeof orders>>();

		const joined = db
			.select()
			.from(orders)
			.innerJoin(orderLines, eq(orderLines.orderId, orders.id))
			.leftJoin(customers, eq(orders.customerId, customers.id));
		type J = typeof joined.resultType;
		expectTypeOf<J['orders']>().toEqualTypeOf<Row<typeof orders>>();
		expectTypeOf<J['orderLines']>().toEqualTypeOf<Row<typeof orderLines>>();
		expectTypeOf<J['customers']>().toEqualTypeOf<Row<
			typeof customers
		> | null>();
		expectTypeOf<HasAny<J>>().toEqualTypeOf<false>();
	});

	test('picked columns: left-joined ones are nullable, aggregates typed', () => {
		const q = db
			.select({
				id: orders.id,
				who: customers.name,
				n: count(),
				total: sum(orders.total),
				mean: avg(orders.total),
				last: max(orders.createdAt),
			})
			.from(orders)
			.leftJoin(customers, eq(orders.customerId, customers.id));
		expectTypeOf(q.resultType).toEqualTypeOf<{
			id: string;
			who: string | null;
			n: number;
			total: string | null;
			mean: string | null;
			last: Date | null;
		}>();
		expectTypeOf<HasAny<typeof q.resultType>>().toEqualTypeOf<false>();

		const inner = db
			.select({ who: customers.name })
			.from(orders)
			.innerJoin(customers, eq(orders.customerId, customers.id));
		expectTypeOf(inner.resultType).toEqualTypeOf<{ who: string }>();
	});

	test('conditions are typed by the column', () => {
		db.select({ id: orders.id }).from(orders).where(eq(orders.status, 'paid'));
		db.select({ id: orders.id })
			.from(orders)
			.where(inArray(orders.status, ['open']));
		db.select({ id: orders.id }).from(orders).where(gt(count(), 1));
		// @ts-expect-error not a member of the enum
		eq(orders.status, 'shipped');
		// @ts-expect-error a number is not a string column's value
		eq(orders.number, 1);
		// @ts-expect-error not a column
		db.select({ x: orders.nope });
		// @ts-expect-error not an enum member in a list
		inArray(orders.status, ['nope']);
	});

	test('mutations: returning is typed, values follow Insert and Update', () => {
		const inserted = db.insert(customers).values({ name: 'a' }).returning();
		expectTypeOf(inserted.resultType).toEqualTypeOf<Row<typeof customers>>();
		const picked = db
			.update(orders)
			.set({ status: 'paid' })
			.where(eq(orders.id, 'x'))
			.returning({ id: orders.id, status: orders.status });
		expectTypeOf(picked.resultType).toEqualTypeOf<{
			id: string;
			status: 'open' | 'paid' | 'void';
		}>();
		expectTypeOf(db.delete(orders).returning().resultType).toEqualTypeOf<
			Row<typeof orders>
		>();
		expectTypeOf<
			Parameters<InsertQuery<typeof customers>['values']>[0]
		>().toMatchTypeOf<
			Insert<typeof customers> | readonly Insert<typeof customers>[]
		>();

		// @ts-expect-error name is required
		db.insert(customers).values({ email: 'a' });
		// @ts-expect-error bad enum member
		db.update(orders).set({ status: 'shipped' });
		// @ts-expect-error the primary key is not updatable
		db.update(orders).set({ id: 'x' });
		// @ts-expect-error a column of another table
		db.insert(customers).values({ name: 'a' }).returning({ n: orders.number });
		db.insert(customers)
			.values({ name: 'a' })
			.onConflictDoUpdate({
				target: [customers.email],
				set: { name: excluded(customers.name) },
			});
	});

	test('a CTE is a table with typed columns', () => {
		const big = cte(
			'big',
			db
				.select({ id: orders.id, total: orders.total, who: customers.name })
				.from(orders)
				.leftJoin(customers, eq(orders.customerId, customers.id)),
		);
		const q = db.select({ id: big.id, who: big.who }).from(big);
		expectTypeOf(q.resultType).toEqualTypeOf<{
			id: string;
			who: string | null;
		}>();
		const all = db.select().from(big);
		expectTypeOf(all.resultType).toEqualTypeOf<{
			id: string;
			total: string;
			who: string | null;
		}>();
	});

	test('raw sql is typed by declaration', () => {
		const q = db.sql<{
			id: string;
			n: number;
		}>`select ${orders.id} as id from ${orders} where ${orders.total} > ${'5'}`;
		expectTypeOf(q.rowType).toEqualTypeOf<{ id: string; n: number }>();
		// @ts-expect-error a symbol cannot be a parameter
		db.sql`select ${Symbol('x')}`;
		db.sql`select ${db.sql.param(orders.total, '5')}`;
		// @ts-expect-error a number is not the column's type
		db.sql.param(orders.total, 5);
	});

	test('a database handle and a transaction are executors', () => {
		expectTypeOf<Db>().toMatchTypeOf<Executor>();
		expectTypeOf<Tx>().toMatchTypeOf<Executor>();
	});
});
