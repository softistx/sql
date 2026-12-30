import { beforeAll, describe, expect, test } from 'bun:test';
import { and, count, cte, eq, gt, ne } from '../index';
import { alias } from '../schema';
import { createTestDatabases } from '../testing';
import * as fixtures from './fixtures';
import { customers, orders } from './fixtures';

const dbs = await createTestDatabases({ schema: fixtures });

const ADA = '0198c0a0-0000-7000-8000-000000000001';
const BOB = '0198c0a0-0000-7000-8000-000000000002';

describe.skipIf(!dbs.available)('alias (PostgreSQL)', () => {
	const t = dbs.useTestDb();
	const buyer = alias(customers, 'buyer');
	const payer = alias(customers, 'payer');
	const other = alias(orders, 'other');

	beforeAll(async () => {
		await t.db.insert(customers).values([
			{ id: ADA, name: 'Ada' },
			{ id: BOB, name: 'Bob' },
		]);
		await t.db.insert(orders).values([
			{ customerId: ADA, number: 'A1', quantity: 1 },
			{ customerId: ADA, number: 'A2', quantity: 2 },
			{ customerId: BOB, number: 'B1', quantity: 3 },
		]);
	});

	test('one table joined twice, each name its own row', async () => {
		const rows = await t.db
			.select({ number: orders.number, b: buyer.name, p: payer.name })
			.from(orders)
			.innerJoin(buyer, eq(buyer.id, orders.customerId))
			.innerJoin(payer, ne(payer.id, orders.customerId))
			.orderBy(orders.number);
		expect(rows).toEqual([
			{ number: 'A1', b: 'Ada', p: 'Bob' },
			{ number: 'A2', b: 'Ada', p: 'Bob' },
			{ number: 'B1', b: 'Bob', p: 'Ada' },
		]);
	});

	test('a self-join pairs the rows of one table', async () => {
		const rows = await t.db
			.select({ first: orders.number, second: other.number })
			.from(orders)
			.innerJoin(
				other,
				and(
					eq(other.customerId, orders.customerId),
					gt(other.quantity, orders.quantity),
				),
			);
		expect(rows).toEqual([{ first: 'A1', second: 'A2' }]);
	});

	test('whole rows are keyed by the alias, null when nothing joins', async () => {
		const rows = await t.db
			.select()
			.from(customers)
			.leftJoin(payer, and(eq(payer.id, customers.id), eq(payer.name, 'Ada')))
			.orderBy(customers.name);
		const ada = { id: ADA, name: 'Ada', email: null };
		expect(rows).toEqual([
			{ customers: ada, payer: ada },
			{ customers: { id: BOB, name: 'Bob', email: null }, payer: null },
		]);
	});

	test('one aliased table gives flat rows', async () => {
		const rows = await t.db.select().from(buyer).where(eq(buyer.name, 'Bob'));
		expect(rows).toEqual([{ id: BOB, name: 'Bob', email: null }]);
	});

	test('group by and having on an aliased table', async () => {
		const rows = await t.db
			.select({ who: other.customerId, n: count(other.id) })
			.from(other)
			.groupBy(other.customerId)
			.having(gt(count(other.id), 1));
		expect(rows).toEqual([{ who: ADA, n: 2 }]);
	});

	test('a CTE joined to its own alias', async () => {
		const big = cte(
			'big',
			t.db
				.select({ number: orders.number })
				.from(orders)
				.where(gt(orders.quantity, 1)),
		);
		const again = alias(big, 'again');
		const rows = await t.db
			.select({ a: big.number, b: again.number })
			.from(big)
			.innerJoin(again, eq(again.number, big.number))
			.orderBy(big.number);
		expect(rows).toEqual([
			{ a: 'A2', b: 'A2' },
			{ a: 'B1', b: 'B1' },
		]);
	});
});
