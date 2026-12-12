import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb } from '../connection/db';
import { requireDatabase, testUrl } from '../connection/test-database';
import { MigrationError } from '../errors';
import { index, table, text, uuid, uuidPrimaryKey } from '../schema';
import { diffSnapshots, renderSteps } from './diff';
import { listMigrations, migrate } from './runner';
import { emptySnapshot, snapshotOf } from './snapshot';

const available = await requireDatabase('migration runner specs');

describe.skipIf(!available)('migrate (PostgreSQL)', () => {
	const db = createDb(testUrl);
	const dirs: string[] = [];
	const cleanup = () =>
		db.query(
			'drop table if exists _sql_migrations, sql_mig_a, sql_mig_b, sql_mig_c, sql_mig_d cascade',
		);
	const folder = async (files: Record<string, string>) => {
		const dir = await mkdtemp(join(tmpdir(), 'sql-mig-'));
		dirs.push(dir);
		for (const [name, body] of Object.entries(files))
			await writeFile(join(dir, name), body);
		return dir;
	};
	const run = (dir: string) => migrate({ url: testUrl, dir });
	const ids = async () =>
		(
			await db.query<{ id: string }>(
				'select id from _sql_migrations order by id',
			)
		).map((r) => r.id);

	beforeAll(cleanup);
	afterAll(async () => {
		await cleanup();
		await db.close();
		await Promise.all(dirs.map((d) => rm(d, { recursive: true })));
	});

	test('applies in order, records them, and is idempotent', async () => {
		await cleanup();
		const dir = await folder({
			'20260102000000_b.sql': 'alter table sql_mig_a add column v int;',
			'20260101000000_a.sql': 'create table sql_mig_a (id int primary key);',
			'snapshot.json': '{}',
		});
		const first = await run(dir);
		expect(first.applied.map((a) => a.id)).toEqual([
			'20260101000000',
			'20260102000000',
		]);
		expect(await ids()).toEqual(['20260101000000', '20260102000000']);
		const row = (
			await db.query<{ checksum: string; name: string; durationMs: number }>(
				'select checksum, name, duration_ms as "durationMs" from _sql_migrations order by id',
			)
		)[0];
		expect(row?.checksum).toMatch(/^[0-9a-f]{64}$/);
		expect(row?.name).toBe('a');
		const second = await run(dir);
		expect(second.applied).toHaveLength(0);
		expect(second.skipped).toBe(2);
		// A new file after the last applied one runs alone.
		await writeFile(
			join(dir, '20260103000000_c.sql'),
			'alter table sql_mig_a add column w int;',
		);
		expect((await run(dir)).applied).toHaveLength(1);
	});

	test('refuses an edited applied file and a missing one', async () => {
		await cleanup();
		const dir = await folder({
			'20260101000000_a.sql': 'create table sql_mig_a (id int primary key);',
		});
		await run(dir);
		await writeFile(
			join(dir, '20260101000000_a.sql'),
			'create table sql_mig_a (id bigint primary key);',
		);
		const err = await run(dir).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(MigrationError);
		expect((err as MigrationError).code).toBe('checksum-mismatch');
		await rm(join(dir, '20260101000000_a.sql'));
		const gone = await run(dir).catch((e: unknown) => e);
		expect((gone as MigrationError).code).toBe('missing-file');
	});

	test('a failing file rolls back alone and stops the queue', async () => {
		await cleanup();
		const dir = await folder({
			'20260101000000_a.sql': 'create table sql_mig_a (id int primary key);',
			'20260102000000_bad.sql': 'create table sql_mig_b (id int); select 1/0;',
			'20260103000000_c.sql': 'create table sql_mig_c (id int);',
		});
		const err = await run(dir).catch((e: unknown) => e);
		expect((err as MigrationError).code).toBe('migration-failed');
		expect(await ids()).toEqual(['20260101000000']);
		const b = await db.query("select to_regclass('sql_mig_b') as t");
		expect(b[0]).toEqual({ t: null });
	});

	test('refuses two files with the same id, naming both', async () => {
		const dir = await folder({
			'20260101000000_a.sql': 'select 1;',
			'20260101000000_b.sql': 'select 2;',
		});
		const err = await listMigrations(dir).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(MigrationError);
		expect((err as MigrationError).code).toBe('duplicate-id');
		expect((err as MigrationError).message).toContain('20260101000000_a.sql');
		expect((err as MigrationError).message).toContain('20260101000000_b.sql');
		const run1 = await run(dir).catch((e: unknown) => e);
		expect((run1 as MigrationError).code).toBe('duplicate-id');
	});

	test('keeps the cause of a failing file', async () => {
		await cleanup();
		const dir = await folder({
			'20260101000000_bad.sql': 'select 1/0;',
		});
		const err = await run(dir).catch((e: unknown) => e);
		expect((err as MigrationError).code).toBe('migration-failed');
		expect((err as MigrationError).cause).toBeInstanceOf(Error);
	});

	test('a table rename, then a migration on its pk and policy, applies', async () => {
		await cleanup();
		const make = (name: string, tenant: boolean, pk: 'id' | 'code') =>
			snapshotOf({
				t: table(
					{
						id: pk === 'id' ? uuidPrimaryKey() : uuid().notNull(),
						organisationId: uuid().notNull(),
						code: pk === 'code' ? text().primaryKey() : text(),
						label: text(),
					},
					{
						name,
						indexes: (c) => [index(c.label)],
						...(tenant ? { tenant: 'organisationId' } : {}),
					},
				),
			});
		const v1 = make('sql_mig_c', true, 'id');
		const v2 = make('sql_mig_d', true, 'id');
		const v3 = make('sql_mig_d', false, 'code');
		const dir = await folder({
			'20260101000000_create.sql': renderSteps(
				diffSnapshots(emptySnapshot, v1),
			),
			'20260102000000_rename.sql': renderSteps(diffSnapshots(v1, v2)),
			'20260103000000_change.sql': renderSteps(diffSnapshots(v2, v3)),
		});
		expect((await run(dir)).applied).toHaveLength(3);
		const pk = await db.query<{ conname: string }>(
			"select conname from pg_constraint where conrelid = 'sql_mig_d'::regclass and contype = 'p'",
		);
		expect(pk).toEqual([{ conname: 'sql_mig_d_pkey' }]);
	});

	test('refuses a new file older than the last applied one', async () => {
		await cleanup();
		const dir = await folder({
			'20260102000000_a.sql': 'create table sql_mig_a (id int primary key);',
		});
		await run(dir);
		await writeFile(join(dir, '20260101000000_old.sql'), 'select 1;');
		const err = await run(dir).catch((e: unknown) => e);
		expect((err as MigrationError).code).toBe('out-of-order');
	});

	test('concurrent runners are serialised by the lock', async () => {
		await cleanup();
		const dir = await folder({
			'20260101000000_a.sql':
				'create table sql_mig_a (id int primary key); select pg_sleep(0.5);',
			'20260102000000_b.sql': 'insert into sql_mig_a values (1);',
		});
		const results = await Promise.all([run(dir), run(dir), run(dir)]);
		expect(results.reduce((n, r) => n + r.applied.length, 0)).toBe(2);
		expect(await ids()).toEqual(['20260101000000', '20260102000000']);
	});

	test('a TypeScript data migration runs in the same queue', async () => {
		await cleanup();
		const dir = await folder({
			'20260101000000_a.sql':
				'create table sql_mig_a (id int primary key, v text);',
			'20260102000000_seed.ts': `export async function up(tx) {
				await tx.query("insert into sql_mig_a (id, v) values ($1, $2)", [1, 'seeded']);
			}`,
			'20260103000000_after.sql': "update sql_mig_a set v = v || '!';",
		});
		await run(dir);
		const rows = await db.query<{ v: string }>('select v from sql_mig_a');
		expect(rows).toEqual([{ v: 'seeded!' }]);
		expect(await ids()).toHaveLength(3);
	});
});
