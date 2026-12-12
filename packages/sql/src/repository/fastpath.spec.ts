import { describe, expect, test } from 'bun:test';
import { createDb, type Db } from '../connection';
import { VersionConflictError } from '../errors';
import { createTestDatabases } from '../testing';
import * as fixtures from './fixtures';
import { APP_ROLE, files, folders, projects } from './fixtures';

const dbs = await createTestDatabases({
	schema: fixtures,
	setup: async (db) => {
		await db.query(
			`do $$ begin if not exists (select from pg_roles where rolname = '${APP_ROLE}') then create role ${APP_ROLE} login password '${APP_ROLE}'; end if; end $$`,
		);
		await db.query(`grant all on all tables in schema public to ${APP_ROLE}`);
	},
});

const A = '00000000-0000-4000-8000-00000000000a';
type AppDb = Db<typeof fixtures>;

/** What a db ran: the transactions it opened and the statements it sent. */
interface Log {
	transactions: string[];
	statements: string[];
}

describe.skipIf(!dbs.available)('repository writes and transactions', () => {
	const t = dbs.useTestDb();
	const opened: AppDb[] = [];
	const logs: Log[] = [];
	/** `failOn` makes the statements that contain it fail, to see what is rolled back. */
	const app = (failOn?: string): { db: AppDb; log: Log } => {
		const u = new URL(t.url);
		u.username = APP_ROLE;
		u.password = APP_ROLE;
		const log: Log = { transactions: [], statements: [] };
		const db = createDb({
			url: u.toString(),
			schema: fixtures,
			max: 2,
			instrument: {
				query: (info, next) => {
					log.statements.push(info.text);
					if (failOn !== undefined && info.text.includes(failOn))
						return Promise.reject(new Error('injected failure'));
					return next();
				},
				transaction: (info, next) => {
					log.transactions.push(info.kind);
					return next();
				},
			},
		});
		opened.push(db);
		logs.push(log);
		return { db, log };
	};

	test('an update on a table without a tenant is one statement, no transaction', async () => {
		const { db, log } = app();
		const repo = db.repository(folders);
		const row = await repo.insert({ name: 'f' });
		log.statements.length = 0;
		const next = await repo.update(
			row.id,
			{ name: 'g' },
			{ expectedVersion: 1 },
		);
		expect(next).toMatchObject({ name: 'g', version: 2 });
		expect(log.transactions).toEqual([]);
		expect(log.statements).toHaveLength(1);
	});

	test('a version conflict reads the row, still outside a transaction', async () => {
		const { db, log } = app();
		const repo = db.repository(folders);
		const row = await repo.insert({ name: 'f' });
		await repo.update(row.id, { name: 'g' });
		log.statements.length = 0;
		const conflict = repo.update(row.id, { name: 'h' }, { expectedVersion: 1 });
		await expect(conflict).rejects.toBeInstanceOf(VersionConflictError);
		await expect(conflict).rejects.toMatchObject({
			expectedVersion: 1,
			actualVersion: 2,
		});
		expect(log.transactions).toEqual([]);
		expect(log.statements).toHaveLength(2); // the update, then the read
		expect((await repo.findById(row.id))?.name).toBe('g');
	});

	test('a missing row answers undefined, with or without an expected version', async () => {
		const { db, log } = app();
		const repo = db.repository(folders);
		const id = Bun.randomUUIDv7();
		expect(await repo.update(id, { name: 'x' })).toBeUndefined();
		expect(
			await repo.update(id, { name: 'x' }, { expectedVersion: 1 }),
		).toBeUndefined();
		expect(log.transactions).toEqual([]);
	});

	test('a tenant-scoped repository on a db stays in a transaction', async () => {
		const { db, log } = app();
		const repo = db.repository(projects).scoped(A);
		const row = await repo.insert({ name: 'p' });
		log.transactions.length = 0;
		const next = await repo.update(
			row.id,
			{ name: 'q' },
			{ expectedVersion: 1 },
		);
		expect(next?.version).toBe(2);
		expect(log.transactions).toEqual(['transaction']);
		log.transactions.length = 0;
		await repo.softDelete(row.id);
		expect(log.transactions).toEqual(['transaction']);
	});

	test('on a Tx an update still opens a savepoint', async () => {
		const { db, log } = app();
		const row = await db.repository(folders).insert({ name: 'f' });
		log.transactions.length = 0;
		await db.transaction(async (tx) => {
			await tx.repository(folders).update(row.id, { name: 'g' });
		});
		expect(log.transactions).toEqual(['transaction', 'savepoint']);
	});

	test('a soft delete with nothing below it is one statement', async () => {
		const { db, log } = app();
		const repo = db.repository(files);
		const folder = await db.repository(folders).insert({ name: 'f' });
		const file = await repo.insert({ folderId: folder.id, name: 'a' });
		log.statements.length = 0;
		expect((await repo.softDelete(file.id))?.deletedAt).toBeInstanceOf(Date);
		expect(log.transactions).toEqual([]);
		expect(log.statements).toHaveLength(1);
	});

	test('a soft-delete cascade stays one atomic transaction', async () => {
		const { db, log } = app('update "files"');
		const folder = await db.repository(folders).insert({ name: 'f' });
		// the child is written through a db that does not fail
		const clean = app();
		await clean.db.repository(files).insert({ folderId: folder.id, name: 'a' });
		log.transactions.length = 0;
		await expect(db.repository(folders).softDelete(folder.id)).rejects.toThrow(
			'injected failure',
		);
		expect(log.transactions).toEqual(['transaction']);
		// the parent's update was rolled back with the failed cascade
		expect(
			await clean.db.repository(folders).findById(folder.id),
		).toBeDefined();
	});

	test('close', async () => {
		for (const db of opened) await db.close();
	});
});
