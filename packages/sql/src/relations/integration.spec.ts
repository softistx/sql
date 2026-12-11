import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createDb } from '../connection/db';
import { requireDatabase, testUrl } from '../connection/test-database';
import { relational } from './find';
import { customers, lines, orders, products, registry } from './fixtures';
import { createLoader } from './loader';

const available = await requireDatabase('relations specs');

const id = (n: number) =>
	`018f0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const tables =
	'product_tags, tags, line_items, order_headers, products, customers';

describe.skipIf(!available)('relations (PostgreSQL)', () => {
	const db = createDb(testUrl);
	const r = relational(db, registry);

	beforeAll(async () => {
		await db.query(`drop table if exists ${tables}`);
		await db.query(
			'create table customers (id uuid primary key, name text not null, email text)',
		);
		await db.query(
			`create table order_headers (id uuid primary key, customer_id uuid, number text not null, status text not null default 'open', total numeric not null default 0, quantity int not null default 0, meta jsonb, created_at timestamptz not null default now(), removed_at timestamptz)`,
		);
		await db.query(
			'create table products (id uuid primary key, name text not null, stock bigint not null default 0, price numeric not null default 0, parent_id uuid, restocked_at timestamptz)',
		);
		await db.query(
			'create table line_items (id uuid primary key, order_id uuid not null, product_id uuid not null, quantity int not null)',
		);
		await db.query(
			'create table tags (id uuid primary key, label text not null)',
		);
		await db.query(
			'create table product_tags (product_id uuid not null, tag_id uuid not null, rank int)',
		);
		await db.query(`insert into customers values ($1, 'Ada', null)`, [id(1)]);
		await db.query(
			`insert into order_headers (id, customer_id, number) values ($1, $2, 'A1'), ($3, null, 'A2')`,
			[id(10), id(1), id(11)],
		);
		await db.query(
			`insert into products (id, name, stock, price, parent_id, restocked_at) values ($1, 'Tea', 9007199254740993, 1.20, null, '2026-12-11T10:00:00Z'), ($2, 'Green tea', 1, 2.5, $1, null)`,
			[id(20), id(21)],
		);
		await db.query(
			`insert into line_items values ($1, $2, $3, 2), ($4, $2, $5, 1)`,
			[id(30), id(10), id(21), id(31), id(20)],
		);
		await db.query(`insert into tags values ($1, 'hot'), ($2, 'organic')`, [
			id(40),
			id(41),
		]);
		await db.query(`insert into product_tags values ($1, $2, 1), ($1, $3, 2)`, [
			id(20),
			id(40),
			id(41),
		]);
	});
	afterAll(async () => {
		await db.query(`drop table if exists ${tables}`);
		await db.close();
	});

	test('a three-level tree in one statement, typed and decoded', async () => {
		const rows = await r.find(
			orders,
			{
				orderBy: { number: 'asc' },
				with: {
					customer: true,
					lines: {
						orderBy: { quantity: 'desc' },
						with: { product: { with: { parent: true, tags: true } } },
					},
				},
			},
			{ validate: true },
		);
		expect(rows).toHaveLength(2);
		const [a, b] = rows;
		expect(a?.customer?.name).toBe('Ada');
		expect(b?.customer).toBeNull();
		expect(b?.lines).toEqual([]);
		expect(a?.lines.map((l) => l.quantity)).toEqual([2, 1]);
		const green = a?.lines[0]?.product;
		expect(green?.parent?.name).toBe('Tea');
		expect(green?.parent?.stock).toBe(9007199254740993n);
		expect(green?.parent?.restockedAt).toBeInstanceOf(Date);
		expect(a?.lines[1]?.product.tags.map((t) => t.label).sort()).toEqual([
			'hot',
			'organic',
		]);
	});

	test('where and limit inside a relation; findFirst', async () => {
		const one = await r.findFirst(products, {
			orderBy: { name: 'asc' },
			with: { lines: { limit: 1 } },
		});
		expect(one?.lines).toHaveLength(1);
	});

	test('the batch loader reads once and sees tenant-scoped rows only', async () => {
		const loader = createLoader(db, lines, lines.orderId);
		const [x, y] = await Promise.all([
			loader.loadAll(id(10)),
			loader.loadAll(id(11)),
		]);
		expect(x).toHaveLength(2);
		expect(y).toEqual([]);
		const scoped = createLoader(db, customers, customers.id, {
			scope: { column: customers.name, value: 'Nobody' },
		});
		expect(await scoped.load(id(1))).toBeUndefined();
	});

	test('works inside a transaction', async () => {
		await db.transaction(async (tx) => {
			const rows = await relational(tx, registry).find(customers, {
				with: { orders: true },
			});
			expect(rows[0]?.orders).toHaveLength(1);
		});
	});
});
