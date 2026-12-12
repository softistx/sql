import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
	bigint,
	enumeration,
	eq,
	insertSchema,
	integer,
	jsonb,
	numeric,
	RowValidationError,
	selectSchema,
	table,
	text,
	timestamptz,
	uuidPrimaryKey,
} from '../index';
import { createTestDatabases } from './harness';

const accounts = table({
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

const dbs = await createTestDatabases({ schema: { itAccounts: accounts } });

describe.skipIf(!dbs.available)('decoding against the derived Zod', () => {
	const t = dbs.useTestDb();

	test('bigint and numeric come back as the schema says', async () => {
		const big = 9_007_199_254_740_993n; // 2^53 + 1: a number would lose it
		const row = (
			await t.db
				.insert(accounts)
				.values({
					name: 'a',
					balance: '12345678901234567890.123456',
					views: big,
				})
				.returning()
		)[0];
		expect(row?.views).toBe(big);
		expect(row?.balance).toBe('12345678901234567890.123456');
		const [read] = await t.db.select().from(accounts);
		expect(read?.views).toBe(big);
		expect(typeof read?.balance).toBe('string');
		expect(selectSchema(accounts).safeParse(read).success).toBe(true);
		const negative = await t.db
			.insert(accounts)
			.values({ name: 'n', balance: '-0.5', views: -big })
			.returning();
		expect(negative[0]?.views).toBe(-big);
		expect(negative[0]?.balance).toBe('-0.5');
		const nulls = await t.db.insert(accounts).values({ name: 'z' }).returning();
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

	const rowCount = async () => (await t.db.select().from(accounts)).length;

	test('a mutation without returning reports affected rows', async () => {
		const raw = await t.db.query('update it_accounts set visits = visits + 1');
		expect((raw as { count?: number }).count).toBe(await rowCount());
		const done = await t.db.update(accounts).set({ visits: 5 }).everyRow();
		expect(done.count).toBe(await rowCount());
		const none = await t.db
			.update(accounts)
			.set({ visits: 6 })
			.where(eq(accounts.name, 'missing'));
		expect(none.count).toBe(0);
	});
});

describe.skipIf(!dbs.available)('query builder round trip', () => {
	const t = dbs.useTestDb();

	test('insert, select, update, delete with row validation on', async () => {
		const id = crypto.randomUUID();
		const inserted = await t.db
			.insert(accounts)
			.values({ id, name: 'one', meta: { tag: 'x' }, openedAt: new Date(0) })
			.returning()
			.all({ validate: true });
		expect(inserted[0]).toMatchObject({
			id,
			name: 'one',
			status: 'open',
			balance: '0',
			visits: 0,
			meta: { tag: 'x' },
		});
		expect(inserted[0]?.openedAt?.getTime()).toBe(0);

		const found = await t.db
			.select()
			.from(accounts)
			.where(eq(accounts.id, id))
			.all({ validate: true });
		expect(found).toHaveLength(1);

		const updated = await t.db
			.update(accounts)
			.set({ name: 'two', status: 'closed', balance: '10.50' })
			.where(eq(accounts.id, id))
			.returning()
			.all({ validate: true });
		expect(updated[0]).toMatchObject({
			name: 'two',
			status: 'closed',
			balance: '10.50',
		});

		const removed = await t.db.delete(accounts).where(eq(accounts.id, id));
		expect(removed.count).toBe(1);
		expect(await t.db.select().from(accounts)).toHaveLength(0);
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
			t.db.select().from(accounts).all({ validate: true }),
		).rejects.toBeInstanceOf(RowValidationError);
		expect(
			await t.db.select().from(accounts).all({ validate: false }),
		).toHaveLength(1);
		expect(insertSchema(accounts).safeParse({ name: 'x' }).success).toBe(true);
	});
});
