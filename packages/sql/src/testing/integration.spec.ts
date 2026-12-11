import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
	bigint,
	deleteFrom,
	enumeration,
	eq,
	insert,
	insertSchema,
	integer,
	jsonb,
	numeric,
	RowValidationError,
	select,
	selectSchema,
	table,
	text,
	timestamptz,
	update,
	uuidPrimaryKey,
} from '../index';
import { createTestDatabases } from './harness';

const accounts = table('itAccounts', {
	id: uuidPrimaryKey(),
	name: text().notNull(),
	status: enumeration(['open', 'closed'] as const)
		.notNull()
		.default('open'),
	balance: numeric().notNull().default('0'),
	views: bigint(),
	visits: integer().notNull().default(0),
	meta: jsonb(z.object({ tag: z.string() })),
	openedAt: timestamptz(),
});

const dbs = await createTestDatabases({ schema: [accounts] });

describe.skipIf(!dbs.available)('decoding against the derived Zod', () => {
	const t = dbs.useTestDb();

	test('bigint and numeric come back as the schema says', async () => {
		const big = 9_007_199_254_740_993n; // 2^53 + 1: a number would lose it
		const row = (
			await insert(accounts)
				.values({
					name: 'a',
					balance: '12345678901234567890.123456',
					views: big,
				})
				.returning()
				.run(t.db)
		)[0];
		expect(row?.views).toBe(big);
		expect(row?.balance).toBe('12345678901234567890.123456');
		const [read] = await select().from(accounts).run(t.db);
		expect(read?.views).toBe(big);
		expect(typeof read?.balance).toBe('string');
		expect(selectSchema(accounts).safeParse(read).success).toBe(true);
		const negative = await insert(accounts)
			.values({ name: 'n', balance: '-0.5', views: -big })
			.returning()
			.run(t.db);
		expect(negative[0]?.views).toBe(-big);
		expect(negative[0]?.balance).toBe('-0.5');
		const nulls = await insert(accounts)
			.values({ name: 'z' })
			.returning()
			.run(t.db);
		expect(nulls[0]?.views).toBeNull();
	});

	test('a raw read decodes like the derived Zod', async () => {
		const rows = await t.db.query('select views, balance from it_accounts');
		for (const r of rows as { views: unknown; balance: unknown }[]) {
			expect(
				z
					.object({
						views: z.bigint().nullable(),
						balance: z.string().regex(/^-?\d+(\.\d+)?$/),
					})
					.safeParse(r).success,
			).toBe(true);
		}
	});

	const rowCount = async () => (await select().from(accounts).run(t.db)).length;

	test('a mutation without returning reports affected rows', async () => {
		const raw = await t.db.query('update it_accounts set visits = visits + 1');
		expect((raw as { count?: number }).count).toBe(await rowCount());
		const done = await update(accounts).set({ visits: 5 }).all().run(t.db);
		expect(done.count).toBe(await rowCount());
		const none = await update(accounts)
			.set({ visits: 6 })
			.where(eq(accounts.name, 'missing'))
			.run(t.db);
		expect(none.count).toBe(0);
	});
});

describe.skipIf(!dbs.available)('query builder round trip', () => {
	const t = dbs.useTestDb();

	test('insert, select, update, delete with row validation on', async () => {
		const id = crypto.randomUUID();
		const inserted = await insert(accounts)
			.values({ id, name: 'one', meta: { tag: 'x' }, openedAt: new Date(0) })
			.returning()
			.run(t.db, { validate: true });
		expect(inserted[0]).toMatchObject({
			id,
			name: 'one',
			status: 'open',
			balance: '0',
			visits: 0,
			meta: { tag: 'x' },
		});
		expect(inserted[0]?.openedAt?.getTime()).toBe(0);

		const found = await select()
			.from(accounts)
			.where(eq(accounts.id, id))
			.run(t.db, { validate: true });
		expect(found).toHaveLength(1);

		const updated = await update(accounts)
			.set({ name: 'two', status: 'closed', balance: '10.50' })
			.where(eq(accounts.id, id))
			.returning()
			.run(t.db, { validate: true });
		expect(updated[0]).toMatchObject({
			name: 'two',
			status: 'closed',
			balance: '10.50',
		});

		const removed = await deleteFrom(accounts)
			.where(eq(accounts.id, id))
			.run(t.db);
		expect(removed.count).toBe(1);
		expect(await select().from(accounts).run(t.db)).toHaveLength(0);
	});

	test('validation rejects a row the database let through', async () => {
		await t.db.query(
			"insert into it_accounts (id, name, status) values (gen_random_uuid(), 'bad', 'open')",
		);
		await t.db.query(
			'alter table it_accounts drop constraint it_accounts_status_check',
		);
		await t.db.query("update it_accounts set status = 'weird'");
		await expect(
			select().from(accounts).run(t.db, { validate: true }),
		).rejects.toBeInstanceOf(RowValidationError);
		expect(
			await select().from(accounts).run(t.db, { validate: false }),
		).toHaveLength(1);
		expect(insertSchema(accounts).safeParse({ name: 'x' }).success).toBe(true);
	});
});
