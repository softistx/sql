import { describe, expect, test } from 'bun:test';
import { count, cte, eq, excluded, gt, isNull, relations } from '../index';
import { Repository } from '../repository/repository';
import {
	alias,
	bigint,
	nameTables,
	table,
	text,
	timestamptz,
	uuidPrimaryKey,
} from '../schema';
import * as fixtures from './fixtures';
import { customers, orderLines, orders } from './fixtures';
import { recorder } from './recorder';

const { db } = recorder(fixtures);
const buyer = alias(customers, 'buyer');
const payer = alias(customers, 'payer');

describe('alias', () => {
	test('one table joined twice, under both names', () => {
		const { text } = db
			.select({ b: buyer.name, p: payer.name })
			.from(orders)
			.innerJoin(buyer, eq(buyer.id, orders.customerId))
			.leftJoin(payer, eq(payer.id, orders.customerId))
			.toSQL();
		expect(text).toBe(
			'select "buyer"."name" as "b", "payer"."name" as "p" from "order_headers" inner join "customers" as "buyer" on "buyer"."id" = "order_headers"."customer_id" left join "customers" as "payer" on "payer"."id" = "order_headers"."customer_id"',
		);
	});

	test('a self-join, in from, where, group by, having and order by', () => {
		const other = alias(orders, 'other');
		const { text, params } = db
			.select({ who: other.customerId, n: count(other.id) })
			.from(other)
			.innerJoin(orders, eq(orders.customerId, other.customerId))
			.where(isNull(other.deletedAt))
			.groupBy(other.customerId)
			.having(gt(count(other.id), 1))
			.orderBy(other.customerId)
			.toSQL();
		expect(text).toBe(
			'select "other"."customer_id" as "who", count("other"."id")::int as "n" from "order_headers" as "other" inner join "order_headers" on "order_headers"."customer_id" = "other"."customer_id" where ("other"."removed_at" is null) group by "other"."customer_id" having (count("other"."id")::int > $1) order by "other"."customer_id" asc',
		);
		expect(params).toEqual([1]);
	});

	test('whole rows are keyed by the alias name, decoded and validated', async () => {
		const row = {
			'customers.id': '0198c0a0-0000-7000-8000-000000000001',
			'customers.name': 'Ada',
			'customers.email': null,
			'payer.id': null,
			'payer.name': null,
			'payer.email': null,
		};
		const { db } = recorder(fixtures, [row], { validate: true });
		const rows = await db
			.select()
			.from(customers)
			.leftJoin(payer, eq(payer.id, customers.id));
		expect(rows).toEqual([
			{
				customers: {
					id: row['customers.id'],
					name: 'Ada',
					email: null,
				},
				payer: null,
			},
		]);
	});

	test('column types decode through an alias', async () => {
		const events = table({
			id: uuidPrimaryKey(),
			size: bigint().notNull(),
			at: timestamptz().notNull(),
		});
		const later = alias(events, 'later');
		const { db } = recorder(
			{ events },
			[{ size: 9007199254740993n, at: new Date(0) }],
			{ validate: true },
		);
		const picked = await db
			.select({ size: later.size, at: later.at })
			.from(later);
		expect(picked).toEqual([{ size: 9007199254740993n, at: new Date(0) }]);
		const whole = recorder(
			{ events },
			[{ id: 'not-a-uuid', size: 1n, at: new Date(0) }],
			{ validate: true },
		);
		await expect(whole.db.select().from(later).all()).rejects.toThrow();
	});

	test('a single alias gives flat rows', () => {
		expect(db.select().from(buyer).toSQL().text).toBe(
			'select "buyer"."id" as "id", "buyer"."name" as "name", "buyer"."email" as "email" from "customers" as "buyer"',
		);
	});

	test('the name is quoted as an identifier', () => {
		const odd = alias(customers, 'x" ; drop table customers --');
		expect(db.select({ id: odd.id }).from(odd).toSQL().text).toBe(
			'select "x"" ; drop table customers --"."id" as "id" from "customers" as "x"" ; drop table customers --"',
		);
	});

	test('a name a query cannot carry is refused', () => {
		for (const name of ['', 'a.b', 'a\0b', '__proto__', 'é'.repeat(32)])
			expect(() => alias(customers, name)).toThrow('Alias name');
		expect(() => alias(buyer as never, 'again')).toThrow('not the alias');
	});

	test('two references under one name are refused', () => {
		const twice = db
			.select({ id: orders.id })
			.from(orders)
			.innerJoin(buyer, eq(buyer.id, orders.customerId))
			.innerJoin(alias(customers, 'buyer'), eq(buyer.id, orders.customerId));
		expect(() => twice.toSQL()).toThrow('Two tables are named "buyer"');
		const self = db
			.select({ id: orders.id })
			.from(orders)
			.innerJoin(orders, eq(orders.id, orders.id));
		expect(() => self.toSQL()).toThrow('Two tables are named "order_headers"');
		const taken = db
			.select({ id: orders.id })
			.from(orders)
			.innerJoin(alias(customers, 'order_headers'), eq(orders.id, orders.id));
		expect(() => taken.toSQL()).toThrow('Two tables are named');
	});

	test('two tables under one result key are refused in whole rows only', () => {
		// The alias has the schema key of `orderLines`, whose SQL name differs.
		const clash = alias(customers, 'orderLines');
		const on = eq(clash.id, orderLines.id);
		expect(() =>
			db.select().from(orderLines).innerJoin(clash, on).toSQL(),
		).toThrow('the key "orderLines"');
		expect(() =>
			db.select({ id: clash.id }).from(orderLines).innerJoin(clash, on).toSQL(),
		).not.toThrow();
	});

	test('a column of an alias the query does not join is refused', async () => {
		const { db } = recorder(fixtures, [], { validate: true });
		await expect(
			db.select({ n: buyer.name }).from(customers).all(),
		).rejects.toThrow('is not in this query');
	});

	test('a CTE can be aliased, and its with clause is written once', () => {
		const big = cte(
			'big',
			db.select({ id: orders.id }).from(orders).where(gt(orders.quantity, 1)),
		);
		const again = alias(big, 'again');
		const { text } = db
			.select({ a: big.id, b: again.id })
			.from(big)
			.innerJoin(again, eq(again.id, big.id))
			.toSQL();
		expect(text).toStartWith('with "big" as (select');
		expect(text).toEndWith(
			'from "big" inner join "big" as "again" on "again"."id" = "big"."id"',
		);
		expect(db.select().from(again).toSQL().text).toStartWith('with "big" as');
	});

	test('an alias in a CTE body and in raw sql', () => {
		const names = cte('names', db.select({ n: buyer.name }).from(buyer));
		expect(db.select().from(names).toSQL().text).toBe(
			'with "names" as (select "buyer"."name" as "n" from "customers" as "buyer") select "names"."n" as "n" from "names"',
		);
		expect(db.sql`select ${buyer.name} from ${buyer}`.toSQL().text).toBe(
			'select "buyer"."name" from "customers" as "buyer"',
		);
	});

	test('excluded and conflict targets use the column name only', () => {
		const { text } = db
			.insert(customers)
			.values({ name: 'Ada' })
			.onConflictDoUpdate({
				target: [buyer.id],
				set: { name: excluded(buyer.name) },
			})
			.toSQL();
		expect(text).toContain(
			'on conflict ("id") do update set "name" = excluded',
		);
	});

	test('writes, find, loader, repository and relations refuse an alias', () => {
		const bad = buyer as unknown as typeof customers;
		expect(() => db.insert(bad)).toThrow('insert does not take an alias');
		expect(() => db.update(bad)).toThrow('update does not take an alias');
		expect(() => db.delete(bad)).toThrow('delete does not take an alias');
		expect(() => db.find(bad)).toThrow('find does not take an alias');
		expect(() => db.findFirst(bad)).toThrow('find does not take an alias');
		expect(() => db.loader(bad, bad.id)).toThrow('loader does not take');
		expect(() => db.scoped('t').find(bad)).toThrow('find does not take');
		expect(() => db.scoped('t').loader(bad, bad.id)).toThrow('loader does not');
		expect(() => new Repository(undefined as never, bad)).toThrow(
			'repository does not take',
		);
		expect(() => relations(bad, () => ({}))).toThrow('relations does not take');
		expect(() =>
			relations(orders, ({ one }) => ({
				buyer: one(bad, { from: orders.customerId, to: bad.id }),
			})),
		).toThrow('one does not take');
		expect(() =>
			relations(orders, ({ many }) => ({
				buyers: many(bad, { from: orders.id, to: bad.id }),
			})),
		).toThrow('many does not take');
	});

	test('an alias exported from the schema module names no table', () => {
		const people = table({ id: uuidPrimaryKey(), name: text() });
		const manager = alias(people, 'manager');
		const names = nameTables({ people, manager });
		expect(names.entries().map((e) => e.name)).toEqual(['people']);
		expect(names.keyOf(manager)).toBe('manager');
		expect(names.nameOf(manager)).toBe('people');
		const outside = alias(table({ id: uuidPrimaryKey() }), 'out');
		expect(() => names.keyOf(outside)).toThrow("not in this db's schema");
	});
});
