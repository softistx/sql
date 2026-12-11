import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { integer, table, text } from '../schema';
import { orders, organizations } from '../schema/fixtures';
import { checkMigrations, generateMigration, loadTables } from './generate';
import { listMigrations } from './runner';

const dirs: string[] = [];
const tmp = async () => {
	const d = await mkdtemp(join(tmpdir(), 'sql-gen-'));
	dirs.push(d);
	return d;
};
afterAll(() => Promise.all(dirs.map((d) => rm(d, { recursive: true }))));

describe('generate and check', () => {
	test('writes a dated file and the snapshot, then reports no drift', async () => {
		const out = await tmp();
		const tables = [orders, organizations];
		expect((await checkMigrations({ tables, out })).drift).toBe(true);
		const r = await generateMigration({
			tables,
			out,
			name: 'Initial Schema',
			now: new Date('2026-12-11T15:04:05.678Z'),
		});
		expect(r.file).toBe(join(out, '20261211150405_initial_schema.sql'));
		expect((await readdir(out)).sort()).toEqual([
			'20261211150405_initial_schema.sql',
			'snapshot.json',
		]);
		expect(await readFile(r.file as string, 'utf8')).toContain('create table');
		expect((await checkMigrations({ tables, out })).drift).toBe(false);
		const again = await generateMigration({ tables, out });
		expect(again.file).toBeUndefined();
		expect(await listMigrations(out)).toHaveLength(1);
	});

	test('a schema change becomes drift, then a second file', async () => {
		const out = await tmp();
		const v1 = [table('notes', { body: text() })];
		await generateMigration({
			tables: v1,
			out,
			now: new Date('2026-01-01T00:00:00Z'),
		});
		const v2 = [table('notes', { body: text(), n: integer() })];
		expect((await checkMigrations({ tables: v2, out })).drift).toBe(true);
		const r = await generateMigration({
			tables: v2,
			out,
			name: 'add n',
			now: new Date('2026-01-02T00:00:00Z'),
		});
		expect(await readFile(r.file as string, 'utf8')).toBe(
			'alter table "notes" add column "n" integer;\n',
		);
	});

	test('loads the tables a module exports', async () => {
		const tables = await loadTables(
			join(import.meta.dir, '../schema/fixtures.ts'),
		);
		expect(tables.length).toBe(2);
	});
});
