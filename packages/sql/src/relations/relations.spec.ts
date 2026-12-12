import { describe, expect, test } from 'bun:test';
import { eq } from '../query/expr';
import { recorder } from '../query/recorder';
import { relations } from './define';
import * as fixtures from './fixtures';
import { customers, lines, orders, products } from './fixtures';

describe('find: SQL emission', () => {
	const { db } = recorder(fixtures);

	test('no relation: a plain select', () => {
		const { text, params } = db.find(orders, { limit: 2 }).toSQL();
		expect(text).toStartWith('select "order_headers"."id" as "id"');
		expect(text).toEndWith('from "order_headers" limit $1');
		expect(params).toEqual([2]);
	});

	test('one: a correlated subquery returning one object, null when absent', () => {
		const { text } = db.find(orders, { with: { customer: true } }).toSQL();
		expect(text).toContain(
			`(select jsonb_build_object('id', "r1"."id", 'name', "r1"."name", 'email', "r1"."email") from "customers" "r1" where "r1"."id" = "order_headers"."customer_id" limit 1) as "customer"`,
		);
	});

	test('many: json_agg coalesced to an empty array, with where, orderBy, limit bound', () => {
		const { text, params } = db
			.find(orders, {
				where: eq(orders.status, 'open'),
				with: {
					lines: {
						where: (l) => eq(l.quantity, 2),
						orderBy: { quantity: 'desc' },
						limit: 3,
					},
				},
			})
			.toSQL();
		expect(text).toContain(`coalesce(jsonb_agg("r1j"."j"), '[]'::jsonb)`);
		expect(text).toContain(
			`from "line_items" "r1" where "r1"."order_id" = "order_headers"."id" and ("r1"."quantity" = $1) order by "r1"."quantity" desc limit $2`,
		);
		expect(text).toContain('where "order_headers"."status" = $3');
		expect(params).toEqual([2, 3, 'open']);
	});

	test('the same table twice gets distinct aliases; bigint and numeric travel as text', () => {
		const { text } = db
			.find(lines, {
				with: { product: { with: { parent: true } }, order: true },
			})
			.toSQL();
		expect(text).toContain('from "products" "r1"');
		expect(text).toContain('from "products" "r2"');
		expect(text).toContain(`'stock', "r1"."stock"::text`);
		expect(text).toContain(`'price', "r1"."price"::text`);
	});

	test('many-to-many goes through the join table', () => {
		const { text } = db.find(products, { with: { tags: true } }).toSQL();
		expect(text).toContain(
			`exists (select 1 from "product_tags" "j1" where "j1"."product_id" = "products"."id" and "j1"."tag_id" = "r1"."id")`,
		);
	});

	test('an unknown relation is refused at runtime too', () => {
		expect(() =>
			// @ts-expect-error not a relation
			db.find(orders, { with: { nope: true } }).toSQL(),
		).toThrow('Unknown relation "nope"');
	});

	test('a relation named like a column is refused', () => {
		expect(() =>
			relations(orders, ({ one }) => ({
				status: one(customers, { from: orders.customerId, to: customers.id }),
			})),
		).toThrow('has the name of a column');
	});
});

describe('find: decoding', () => {
	test('relations become typed rows: dates, bigints, nested arrays, null one', async () => {
		const created = '2026-12-11T10:00:00+00:00';
		const id = (n: number) => `018f0000-0000-7000-8000-00000000000${n}`;
		const { db, calls } = recorder(fixtures, [
			{
				id: id(1),
				customerId: null,
				number: '1',
				status: 'open',
				total: '9.50',
				quantity: 1,
				meta: null,
				createdAt: new Date(created),
				deletedAt: null,
				customer: null,
				lines: JSON.stringify([
					{
						id: id(2),
						orderId: id(1),
						productId: id(3),
						quantity: 2,
						product: {
							id: id(3),
							name: 'Tea',
							stock: '9007199254740993',
							price: '1.20',
							parentId: null,
							restockedAt: created,
							parent: null,
						},
					},
				]),
			},
		]);
		const rows = await db.find(orders, {
			with: {
				customer: true,
				lines: { with: { product: { with: { parent: true } } } },
			},
		});
		expect(calls).toHaveLength(1);
		const row = rows[0];
		expect(row?.customer).toBeNull();
		const product = row?.lines[0]?.product;
		expect(product?.stock).toBe(9007199254740993n);
		expect(product?.restockedAt).toEqual(new Date(created));
		expect(product?.price).toBe('1.20');
		expect(product?.parent).toBeNull();
	});

	test('a malformed nested row fails validation', async () => {
		const { db } = recorder(fixtures, [
			{
				id: '018f0000-0000-7000-8000-000000000001',
				name: 'n',
				email: null,
				orders: [{ id: 1 }],
			},
		]);
		await expect(
			db.find(customers, { with: { orders: true } }).all({ validate: true }),
		).rejects.toThrow();
	});

	test('findFirst limits to one row and returns it, or undefined', async () => {
		const { db, calls } = recorder(fixtures, []);
		expect(await db.findFirst(orders)).toBeUndefined();
		expect(calls[0]?.text).toContain('limit $1');
		expect(calls[0]?.params).toEqual([1]);
	});
});
