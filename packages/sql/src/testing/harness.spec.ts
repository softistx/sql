import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SQL } from 'bun';
import { integer, table, text, uuidPrimaryKey } from '../schema';
import { createTestDatabases } from './harness';
import { testUrl } from './url';

const things = table({
	id: uuidPrimaryKey(),
	label: text().notNull(),
	n: integer().notNull().default(0),
});

const dbs = await createTestDatabases({
	schema: { harnessThings: things },
	setup: async (db) => {
		await db.query(
			"insert into harness_things (id, label) values (gen_random_uuid(), 'seed')",
		);
	},
});

const names = async (prefix: string): Promise<string[]> => {
	const sql = new SQL({ url: testUrl, max: 1, adapter: 'postgres' });
	try {
		const rows = (await sql.unsafe(
			'select datname from pg_database where datname like $1',
			[`${prefix}%`],
		)) as { datname: string }[];
		return rows.map((r) => r.datname);
	} finally {
		await sql.close();
	}
};

describe.skipIf(!dbs.available)('createTestDatabases', () => {
	const mine = dbs.useTestDb();

	test('a spec file gets the template content in its own database', async () => {
		expect(mine.name).toMatch(/^sql_t_[0-9a-f]{12}$/);
		const rows = await mine.db.query<{ label: string }>(
			'select label from harness_things',
		);
		expect(rows.map((r) => r.label)).toEqual(['seed']);
	});

	test('writes stay in this database', async () => {
		await mine.db.query(
			"insert into harness_things (id, label) values (gen_random_uuid(), 'mine')",
		);
		const other = await dbs.create();
		try {
			const rows = await other.db.query('select 1 from harness_things');
			expect(rows).toHaveLength(1);
		} finally {
			await other.drop();
		}
	});

	test('the template is reused, parallel clones are safe, drop removes them', async () => {
		const [a, b, c] = await Promise.all([
			dbs.create(),
			dbs.create(),
			dbs.create(),
		]);
		expect(new Set([a.name, b.name, c.name]).size).toBe(3);
		expect(await names(dbs.template)).toEqual([dbs.template]);
		await Promise.all([a.drop(), b.drop(), c.drop()]);
		const left = await names('sql_t_');
		expect(left).toContain(mine.name);
		expect(left).not.toContain(a.name);
	});

	test('parallel builds of one template serialise', async () => {
		const other = await createTestDatabases({
			schema: { harnessThings: things },
			setup: async (db) => {
				await db.query(
					"insert into harness_things (id, label) values (gen_random_uuid(), 'x')",
				);
				await new Promise((r) => setTimeout(r, 100));
			},
		});
		const sibling = await createTestDatabases({
			schema: { harnessThings: things },
			setup: async (db) => {
				await db.query(
					"insert into harness_things (id, label) values (gen_random_uuid(), 'x')",
				);
				await new Promise((r) => setTimeout(r, 100));
			},
		});
		expect(sibling.template).toBe(other.template);
		const [x, y] = await Promise.all([other.create(), sibling.create()]);
		expect((await x.db.query('select 1 from harness_things')).length).toBe(1);
		await Promise.all([x.drop(), y.drop()]);
	});
});

describe.skipIf(!dbs.available)('template from migrations', () => {
	test('the template follows the migrations checksum', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'sql-harness-'));
		try {
			await writeFile(
				join(dir, '20260101000000_a.sql'),
				'create table harness_m (id int primary key);',
			);
			const one = await createTestDatabases({ migrations: dir });
			const again = await createTestDatabases({ migrations: dir });
			expect(again.template).toBe(one.template);
			const t = await one.create();
			try {
				await t.db.query('insert into harness_m (id) values (1)');
				const applied = await t.db.query<{ id: string }>(
					'select id from _sql_migrations',
				);
				expect(applied.map((r) => r.id)).toEqual(['20260101000000']);
			} finally {
				await t.drop();
			}
			await writeFile(
				join(dir, '20260102000000_b.sql'),
				'alter table harness_m add column v int;',
			);
			const next = await createTestDatabases({ migrations: dir });
			expect(next.template).not.toBe(one.template);
			const t2 = await next.create();
			try {
				await t2.db.query('insert into harness_m (id, v) values (1, 2)');
			} finally {
				await t2.drop();
			}
		} finally {
			await rm(dir, { recursive: true });
		}
	});
});

describe('unreachable server', () => {
	const url = 'postgres://postgres:x@127.0.0.1:1/postgres';
	const ci = process.env['CI'];
	const testUrlEnv = process.env['SQL_TEST_URL'];
	const restore = (name: string, value: string | undefined): void => {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	};

	afterEach(() => {
		restore('CI', ci);
		restore('SQL_TEST_URL', testUrlEnv);
	});

	test('is unavailable and says so when used', async () => {
		delete process.env['CI'];
		const down = await createTestDatabases({ url });
		expect(down.available).toBe(false);
		const handle = down.useTestDb();
		expect(() => handle.db).toThrow('no PostgreSQL is reachable');
	});

	test('fails in CI, where database specs never skip', async () => {
		process.env['CI'] = 'true';
		process.env['SQL_TEST_URL'] = url;
		await expect(createTestDatabases({ url })).rejects.toThrow(
			'database specs do not skip there',
		);
	});
});
