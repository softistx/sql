import { describe, expect, test } from 'bun:test';
import {
	and,
	avg,
	between,
	count,
	countDistinct,
	cte,
	eq,
	excluded,
	exists,
	gt,
	gte,
	ilike,
	inArray,
	isNotNull,
	isNull,
	like,
	lt,
	lte,
	max,
	min,
	ne,
	not,
	or,
	sum,
} from '../index';
import { table, text as textColumn, uuidPrimaryKey } from '../schema';
import * as fixtures from './fixtures';
import { customers, orderLines, orders } from './fixtures';
import { recorder } from './recorder';

const { db } = recorder(fixtures);

const UUID = /^[0-9a-f-]{36}$/;

describe('select', () => {
	test('all columns of one table, aliased to camelCase keys', () => {
		const { text, params } = db.select().from(orders).toSQL();
		expect(text).toBe(
			'select "order_headers"."id" as "id", "order_headers"."customer_id" as "customerId", "order_headers"."number" as "number", "order_headers"."status" as "status", "order_headers"."total" as "total", "order_headers"."quantity" as "quantity", "order_headers"."meta" as "meta", "order_headers"."created_at" as "createdAt", "order_headers"."removed_at" as "deletedAt" from "order_headers"',
		);
		expect(params).toEqual([]);
	});

	test('picked columns with where, order, limit and offset', () => {
		const { text, params } = db
			.select({ id: orders.id, n: orders.number })
			.from(orders)
			.where(and(eq(orders.status, 'paid'), gt(orders.total, '10')))
			.orderBy(orders.createdAt, 'desc')
			.limit(10)
			.offset(20)
			.toSQL();
		expect(text).toBe(
			'select "order_headers"."id" as "id", "order_headers"."number" as "n" from "order_headers" where (("order_headers"."status" = $1) and ("order_headers"."total" > $2)) order by "order_headers"."created_at" desc limit $3 offset $4',
		);
		expect(params).toEqual(['paid', '10', 10, 20]);
	});

	test('every operator', () => {
		const sqlOf = (e: ReturnType<typeof eq>) =>
			db.select({ id: orders.id }).from(orders).where(e).toSQL();
		const col = '"order_headers"."quantity"';
		expect(sqlOf(ne(orders.quantity, 1)).text).toContain(`${col} <> $1`);
		expect(sqlOf(gte(orders.quantity, 1)).text).toContain(`${col} >= $1`);
		expect(sqlOf(lt(orders.quantity, 1)).text).toContain(`${col} < $1`);
		expect(sqlOf(lte(orders.quantity, 1)).text).toContain(`${col} <= $1`);
		expect(sqlOf(between(orders.quantity, 1, 5))).toMatchObject({
			params: [1, 5],
		});
		expect(sqlOf(between(orders.quantity, 1, 5)).text).toContain(
			`${col} between $1 and $2`,
		);
		expect(sqlOf(like(orders.number, 'A%')).text).toContain('like $1');
		expect(sqlOf(ilike(orders.number, 'a%')).text).toContain('ilike $1');
		expect(sqlOf(isNull(orders.deletedAt)).text).toContain(
			'"order_headers"."removed_at" is null',
		);
		expect(sqlOf(isNotNull(orders.deletedAt)).text).toContain('is not null');
		expect(sqlOf(eq(orders.deletedAt, null)).text).toContain('is null');
		expect(sqlOf(not(eq(orders.status, 'void'))).text).toContain('not (');
		const inList = sqlOf(inArray(orders.status, ['open', 'paid']));
		expect(inList.text).toContain('in ($1, $2)');
		expect(inList.params).toEqual(['open', 'paid']);
		expect(sqlOf(inArray(orders.status, [])).text).toContain('where (false)');
		const either = sqlOf(
			or(eq(orders.status, 'open'), undefined, isNull(orders.deletedAt)),
		);
		expect(either.text).toContain(
			'(("order_headers"."status" = $1) or ("order_headers"."removed_at" is null))',
		);
	});

	test('values are never interpolated', () => {
		const evil = "x'; drop table orders; --";
		const { text, params } = db
			.select({ id: orders.id })
			.from(orders)
			.where(eq(orders.number, evil))
			.toSQL();
		expect(text).not.toContain('drop');
		expect(params).toEqual([evil]);
	});

	test('exists and in with a subquery share one parameter numbering', () => {
		const lines = db
			.select({ id: orderLines.id })
			.from(orderLines)
			.where(
				and(eq(orderLines.orderId, orders.id), gt(orderLines.amount, '5')),
			);
		const { text, params } = db
			.select({ id: orders.id })
			.from(orders)
			.where(and(eq(orders.status, 'paid'), exists(lines)))
			.toSQL();
		expect(text).toContain(
			'exists (select "order_lines"."id" as "id" from "order_lines" where (("order_lines"."order_id" = "order_headers"."id") and ("order_lines"."amount" > $2)))',
		);
		expect(params).toEqual(['paid', '5']);
		const inSub = db
			.select({ id: orders.id })
			.from(orders)
			.where(
				inArray(
					orders.customerId,
					db
						.select({ id: customers.id })
						.from(customers)
						.where(eq(customers.name, 'a')),
				),
			)
			.toSQL();
		expect(inSub.text).toContain(
			'in (select "customers"."id" as "id" from "customers" where ("customers"."name" = $1))',
		);
	});

	test('joins: inner and left, select-all nested by the TypeScript table key', async () => {
		const q = db
			.select()
			.from(orders)
			.innerJoin(orderLines, eq(orderLines.orderId, orders.id))
			.leftJoin(customers, eq(orders.customerId, customers.id));
		const { text } = q.toSQL();
		expect(text).toContain(
			'from "order_headers" inner join "order_lines" on "order_lines"."order_id" = "order_headers"."id" left join "customers" on "order_headers"."customer_id" = "customers"."id"',
		);
		expect(text).toContain('"order_lines"."order_id" as "orderLines.orderId"');
		expect(text).toContain('"order_headers"."id" as "orders.id"');
		const { db: fake } = recorder(fixtures, [
			{
				'orders.id': 'o1',
				'orderLines.id': 'l1',
				'customers.id': null,
				'customers.name': null,
				'customers.email': null,
			},
		]);
		const [row] = await fake
			.select()
			.from(orders)
			.innerJoin(orderLines, eq(orderLines.orderId, orders.id))
			.leftJoin(customers, eq(orders.customerId, customers.id))
			.all({ validate: false });
		expect(row as unknown).toEqual({
			orders: { id: 'o1' },
			orderLines: { id: 'l1' },
			customers: null,
		});
	});

	test('group by, having and aggregates', () => {
		const { text, params } = db
			.select({
				customerId: orders.customerId,
				n: count(),
				distinctStatus: countDistinct(orders.status),
				total: sum(orders.total),
				mean: avg(orders.total),
				first: min(orders.createdAt),
				last: max(orders.createdAt),
			})
			.from(orders)
			.groupBy(orders.customerId)
			.having(gt(count(), 2))
			.toSQL();
		expect(text).toBe(
			'select "order_headers"."customer_id" as "customerId", count(*)::int as "n", count(distinct "order_headers"."status")::int as "distinctStatus", sum("order_headers"."total")::numeric as "total", avg("order_headers"."total")::numeric as "mean", min("order_headers"."created_at") as "first", max("order_headers"."created_at") as "last" from "order_headers" group by "order_headers"."customer_id" having (count(*)::int > $1)',
		);
		expect(params).toEqual([2]);
	});

	test('CTE: with clause first, parameters numbered in text order', () => {
		const big = cte(
			'bigOrders',
			db
				.select({ id: orders.id, total: orders.total })
				.from(orders)
				.where(gt(orders.total, '100')),
		);
		const { text, params } = db
			.select({ id: big.id })
			.from(big)
			.where(eq(big.total, '150'))
			.toSQL();
		expect(text).toBe(
			'with "bigOrders" as (select "order_headers"."id" as "id", "order_headers"."total" as "total" from "order_headers" where ("order_headers"."total" > $1)) select "bigOrders"."id" as "id" from "bigOrders" where ("bigOrders"."total" = $2)',
		);
		expect(params).toEqual(['100', '150']);
	});

	test('a CTE read through a join and through with()', () => {
		const ids = cte('ids', db.select({ id: orders.id }).from(orders));
		const joined = db
			.select({ n: orderLines.label })
			.from(orderLines)
			.innerJoin(ids, eq(ids.id, orderLines.orderId))
			.toSQL();
		expect(joined.text.startsWith('with "ids" as (select')).toBe(true);
		const viaWith = db
			.select({ n: orderLines.label })
			.from(orderLines)
			.with(ids)
			.toSQL();
		expect(viaWith.text.startsWith('with "ids" as (')).toBe(true);
	});
});

describe('insert', () => {
	test('one row: generated and static defaults filled, database defaults left out', () => {
		const { text, params } = db
			.insert(orders)
			.values({ number: 'A1', meta: { source: 'web' } })
			.toSQL();
		expect(text).toBe(
			'insert into "order_headers" ("id", "number", "status", "total", "quantity", "meta") values ($1, $2, $3, $4, $5, $6::text::jsonb)',
		);
		expect(params[0]).toMatch(UUID);
		expect(params.slice(1)).toEqual(['A1', 'open', '0', 0, '{"source":"web"}']);
	});

	test('many rows with different keys use default for the gaps', () => {
		const { text, params } = db
			.insert(customers)
			.values([{ name: 'a', email: 'a@x.test' }, { name: 'b' }])
			.toSQL();
		expect(text).toBe(
			'insert into "customers" ("id", "name", "email") values ($1, $2, $3), ($4, $5, default)',
		);
		expect(params.length).toBe(5);
	});

	test('returning all columns, camelCase', () => {
		const { text } = db
			.insert(customers)
			.values({ name: 'a' })
			.returning()
			.toSQL();
		expect(text).toContain(
			'returning "customers"."id" as "id", "customers"."name" as "name", "customers"."email" as "email"',
		);
	});

	test('returning picked columns', () => {
		const { text } = db
			.insert(customers)
			.values({ name: 'a' })
			.returning({ customerId: customers.id })
			.toSQL();
		expect(text).toMatch(/returning "customers"\."id" as "customerId"$/);
	});

	test('upsert: do nothing and do update with excluded', () => {
		const nothing = db
			.insert(customers)
			.values({ name: 'a' })
			.onConflictDoNothing([customers.email])
			.toSQL();
		expect(nothing.text).toMatch(/on conflict \("email"\) do nothing$/);
		const upsert = db
			.insert(customers)
			.values({ name: 'a', email: 'e' })
			.onConflictDoUpdate({
				target: [customers.email],
				set: { name: excluded(customers.name) },
				where: ne(customers.name, 'z'),
			})
			.returning()
			.toSQL();
		expect(upsert.text).toContain(
			'on conflict ("email") do update set "name" = excluded."name" where "customers"."name" <> $',
		);
		expect(upsert.params.at(-1)).toBe('z');
	});

	test('a column that does not exist is refused', () => {
		expect(() =>
			db
				.insert(customers)
				.values({ name: 'a', nope: 1 } as never)
				.toSQL(),
		).toThrow('"nope" is not a column of (id, name, email)');
	});
});

describe('update and delete', () => {
	test('update with set, where and returning', () => {
		const { text, params } = db
			.update(orders)
			.set({ status: 'paid', deletedAt: null, meta: { source: 'x' } })
			.where(eq(orders.id, 'o1'))
			.returning({ status: orders.status })
			.toSQL();
		expect(text).toBe(
			'update "order_headers" set "status" = $1, "removed_at" = $2, "meta" = $3::text::jsonb where ("order_headers"."id" = $4) returning "order_headers"."status" as "status"',
		);
		expect(params).toEqual(['paid', null, '{"source":"x"}', 'o1']);
	});

	test('update and delete without where are refused unless everyRow() says so', () => {
		expect(() => db.update(orders).set({ status: 'void' }).toSQL()).toThrow(
			'without where',
		);
		expect(() => db.delete(orders).toSQL()).toThrow('without where');
		expect(
			db.update(orders).set({ status: 'void' }).everyRow().toSQL().text,
		).toBe('update "order_headers" set "status" = $1');
		expect(db.delete(orders).everyRow().toSQL().text).toBe(
			'delete from "order_headers"',
		);
	});

	test('a condition that reduces to true counts as no where', () => {
		const update = (c: ReturnType<typeof and>) =>
			db.update(orders).set({ status: 'void' }).where(c);
		expect(() => update(and()).toSQL()).toThrow('without where');
		expect(() => update(and(undefined, undefined)).toSQL()).toThrow(
			'without where',
		);
		expect(() => update(or(and(), eq(orders.id, 'o1'))).toSQL()).toThrow(
			'without where',
		);
		expect(() => db.delete(orders).where(and()).toSQL()).toThrow(
			'without where',
		);
		expect(db.delete(orders).where(and()).everyRow().toSQL().text).toBe(
			'delete from "order_headers"',
		);
		// An empty or() is false: it matches nothing, so it is safe.
		expect(update(or()).toSQL().text).toContain('where (false)');
		expect(update(and(eq(orders.id, 'o1'))).toSQL().text).toContain('where');
	});

	test('all() after returning() still runs the statement and returns its rows', async () => {
		const fake = recorder(fixtures, [{ id: 'o1' }], { validate: false });
		const rows = await fake.db
			.update(orders)
			.set({ status: 'void' })
			.where(eq(orders.id, 'o1'))
			.returning({ id: orders.id })
			.all();
		expect(rows).toEqual([{ id: 'o1' }]);
		expect(fake.calls).toHaveLength(1);
	});

	test('delete with where and returning', () => {
		const { text, params } = db
			.delete(orderLines)
			.where(inArray(orderLines.id, ['a', 'b']))
			.returning({ id: orderLines.id })
			.toSQL();
		expect(text).toBe(
			'delete from "order_lines" where ("order_lines"."id" in ($1, $2)) returning "order_lines"."id" as "id"',
		);
		expect(params).toEqual(['a', 'b']);
	});

	test('a mutation runs through the executor and reports its count', async () => {
		const { calls, db: fake } = recorder(fixtures, [{}, {}]);
		const result = await fake.delete(orders).where(eq(orders.id, 'x'));
		expect(result).toEqual({ count: 2 });
		expect(calls[0]?.params).toEqual(['x']);
	});

	test('a CTE can feed a mutation', () => {
		const ids = cte(
			'stale',
			db
				.select({ id: orders.id })
				.from(orders)
				.where(isNotNull(orders.deletedAt)),
		);
		const { text } = db
			.delete(orderLines)
			.where(inArray(orderLines.orderId, db.select({ id: ids.id }).from(ids)))
			.toSQL();
		expect(text.startsWith('delete from') || text.startsWith('with')).toBe(
			true,
		);
		expect(text).toContain('"stale"');
	});
});

describe('raw sql', () => {
	test('values become parameters, columns and tables become identifiers', () => {
		const min = '5';
		const { text, params } = db.sql<{
			id: string;
		}>`select ${orders.id} as id from ${orders} where ${orders.total} > ${min} and ${orders.createdAt} > ${new Date(0)}`.toSQL();
		expect(text).toBe(
			'select "order_headers"."id" as id from "order_headers" where "order_headers"."total" > $1 and "order_headers"."created_at" > $2',
		);
		expect(params).toEqual(['5', new Date(0)]);
	});

	test('nested fragments, raw, param, join and objects', () => {
		const cond = db.sql`${orders.quantity} > ${3}`;
		const q = db.sql`select 1 from ${orders} where ${cond} order by ${db.sql.raw('1 desc')} -- ${db.sql.join([db.sql`a = ${1}`, db.sql`b = ${2}`], ' and ')} ${db.sql.param(orders.total, '9')} ${{ a: 1 }}`;
		expect(q.toSQL()).toEqual({
			text: 'select 1 from "order_headers" where "order_headers"."quantity" > $1 order by 1 desc -- a = $2 and b = $3 $4 $5',
			params: [3, 1, 2, '9', '{"a":1}'],
		});
	});

	test('a condition builder works inside raw sql, and raw works as a condition', () => {
		const q = db
			.select({ id: orders.id })
			.from(orders)
			.where(db.sql`${orders.quantity} % 2 = ${0}`);
		expect(q.toSQL().text).toContain('("order_headers"."quantity" % 2 = $1)');
	});

	test('runs through the executor, rows as declared', async () => {
		const { calls, db: fake } = recorder(fixtures, [{ id: 'a' }]);
		const rows = await fake.sql<{ id: string }>`select ${1} as id`;
		expect(rows).toEqual([{ id: 'a' }]);
		expect(calls[0]).toEqual({ text: 'select $1 as id', params: [1] });
	});
});

describe('row validation', () => {
	const goodRow = {
		id: 'a',
		customerId: null,
		number: 'n',
		status: 'open',
		total: '1',
		quantity: 1,
		meta: null,
		createdAt: new Date(),
		deletedAt: null,
	};

	test('a bad row is refused when validation is on, passes when off', async () => {
		const { db: on } = recorder(fixtures, [{ ...goodRow, status: 'bogus' }]);
		await expect(
			on.select().from(orders).all({ validate: true }),
		).rejects.toThrow('status');
		const { db: off } = recorder(fixtures, [{ ...goodRow, status: 'bogus' }]);
		expect(
			(await off.select().from(orders).all({ validate: false })).length,
		).toBe(1);
	});

	test('defaults to on outside production, off in production', async () => {
		const previous = process.env['NODE_ENV'];
		try {
			process.env['NODE_ENV'] = 'production';
			const { db: prod } = recorder(fixtures, [
				{ ...goodRow, status: 'bogus' },
			]);
			expect((await prod.select().from(orders)).length).toBe(1);
			process.env['NODE_ENV'] = 'test';
			const { db: dev } = recorder(fixtures, [{ ...goodRow, status: 'bogus' }]);
			await expect(dev.select().from(orders).all()).rejects.toThrow();
		} finally {
			if (previous === undefined) delete process.env['NODE_ENV'];
			else process.env['NODE_ENV'] = previous;
		}
	});

	test('picked columns and aggregates are validated, left-joined columns may be null', async () => {
		const query = (fake: typeof db) =>
			fake
				.select({ n: count(), who: customers.name })
				.from(orders)
				.leftJoin(customers, eq(orders.customerId, customers.id));
		const { db: good } = recorder(fixtures, [{ n: 1, who: null }]);
		expect(await query(good).all({ validate: true })).toEqual([
			{ n: 1, who: null },
		]);
		const { db: bad } = recorder(fixtures, [{ n: 'x', who: null }]);
		await expect(query(bad).all({ validate: true })).rejects.toThrow('n:');
	});

	test('insert returning is validated', async () => {
		const { db: fake } = recorder(fixtures, [
			{ id: 1, name: 'a', email: null },
		]);
		await expect(
			fake
				.insert(customers)
				.values({ name: 'a' })
				.returning()
				.all({ validate: true }),
		).rejects.toThrow('id');
	});
});

describe('names resolve through the db schema', () => {
	test('a table that is not in the schema fails at render', () => {
		const stray = table({ id: uuidPrimaryKey(), label: textColumn() });
		expect(() => db.select().from(stray).toSQL()).toThrow(
			"Table (id, label) is not in this db's schema: export it from the schema module",
		);
	});
});
