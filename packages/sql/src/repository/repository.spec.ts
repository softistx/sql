import { describe, expect, test } from 'bun:test';
import { createDb, type Db } from '../connection';
import {
	isSqlError,
	RowSecurityError,
	TenantNotSetError,
	UsageError,
	VersionConflictError,
} from '../errors';
import { eq } from '../query';
import { createTestDatabases } from '../testing';
import * as fixtures from './fixtures';
import { APP_ROLE, notes, projects, tasks } from './fixtures';
import { InvalidCursorError, ScopeError } from './index';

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
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const D = '00000000-0000-4000-8000-00000000000d';
type AppDb = Db<typeof fixtures>;

function asApp(url: string): AppDb {
	const u = new URL(url);
	u.username = APP_ROLE;
	u.password = APP_ROLE;
	return createDb({ url: u.toString(), schema: fixtures, max: 2 });
}

describe.skipIf(!dbs.available)('repositories on PostgreSQL', () => {
	const t = dbs.useTestDb();
	const apps: AppDb[] = [];
	const app = (): AppDb => {
		const db = asApp(t.url);
		apps.push(db);
		return db;
	};
	const repo = (db: AppDb) => db.repository(projects);
	const taskRepo = (db: AppDb) => db.repository(tasks);

	test('a tenant table refuses unscoped access', async () => {
		const p = repo(app());
		expect(() => p.find()).toThrow(ScopeError);
		await expect(p.find()).rejects.toBeInstanceOf(ScopeError);
		expect(() => app().repository(notes).scoped(A)).toThrow(ScopeError);
	});

	test('scoped inserts fill tenant, actors and version; reads stay in the tenant', async () => {
		const db = app();
		const a = repo(db).scoped(A, 'user-a');
		const b = repo(db).scoped(B, 'user-b');
		const row = await a.insert({ name: 'alpha' });
		expect(row.organisationId).toBe(A);
		expect(row.createdBy).toBe('user-a');
		expect(row.updatedBy).toBe('user-a');
		expect(row.version).toBe(1);
		expect(row.deletedAt).toBeNull();
		await b.insert({ name: 'beta' });
		expect((await a.find()).map((r) => r.name)).toEqual(['alpha']);
		expect(await b.findById(row.id)).toBeUndefined();
		expect((await a.findOne({ name: 'alpha' }))?.id).toBe(row.id);
		await expect(
			a.insert({ name: 'x', organisationId: B }),
		).rejects.toBeInstanceOf(ScopeError);
	});

	test('row-level security blocks another tenant even through raw queries', async () => {
		const db = app();
		await repo(db).scoped(A).insert({ name: 'rls-a' });
		await repo(db).scoped(B).insert({ name: 'rls-b' });
		await db.transaction(async (tx) => {
			await tx.setLocal('app.tenant', A);
			const rows = await tx.query<{ organisationId: string }>(
				'select organisation_id as "organisationId" from projects',
			);
			expect(new Set(rows.map((r) => r.organisationId))).toEqual(new Set([A]));
		});
		// no tenant set: an explicit error, never an empty result
		const unset = db.query('select 1 from projects');
		await expect(unset).rejects.toBeInstanceOf(TenantNotSetError);
		await expect(unset).rejects.toMatchObject({ code: 'tenant-not-set' });
		expect(isSqlError(await unset.catch((e) => e), 'tenant-not-set')).toBe(
			true,
		);
		const empty = await db.transaction(
			async (tx) => tx.query('select 1 from projects'),
			{ tenant: A },
		);
		expect(empty.length).toBeGreaterThan(0);
		// a pooled connection that had a tenant reads back '': same error
		const pooled = db.transaction(async (tx) => {
			await tx.setLocal('app.tenant', '');
			await tx.query('select 1 from projects');
		});
		await expect(pooled).rejects.toMatchObject({ code: 'tenant-not-set' });
		const attempt = db.transaction(async (tx) => {
			await tx.setLocal('app.tenant', A);
			await tx.query(
				`insert into projects (id, organisation_id, name) values ($1, $2, 'x')`,
				[Bun.randomUUIDv7(), B],
			);
		});
		await expect(attempt).rejects.toBeInstanceOf(RowSecurityError);
		await expect(attempt).rejects.toMatchObject({
			code: 'row-security-violation',
		});
		// an update aimed at the other tenant touches nothing
		await db.transaction(async (tx) => {
			await tx.setLocal('app.tenant', A);
			const hit = await tx.query(
				`update projects set name = 'hacked' where organisation_id = $1 returning id`,
				[B],
			);
			expect(hit).toHaveLength(0);
		});
	});

	test('the tenant predicate also holds without the policy (defence in depth)', async () => {
		// the owner role bypasses nothing under FORCE, but a superuser does: only the code predicate remains
		const su = t.db.repository(projects);
		const a = su.scoped(A);
		const names = (await a.find()).map((r) => r.organisationId);
		expect(names.length).toBeGreaterThan(0);
		expect(new Set(names)).toEqual(new Set([A]));
	});

	test('unscoped() is explicit and sees what the role sees', async () => {
		const all = await t.db.repository(projects).unscoped().find();
		expect(new Set(all.map((r) => r.organisationId))).toEqual(new Set([A, B]));
	});

	test('update bumps the version, stamps the actor and detects conflicts', async () => {
		const a = repo(app()).scoped(A, 'editor');
		const row = await a.insert({ name: 'versioned' });
		const next = await a.update(
			row.id,
			{ name: 'versioned 2' },
			{ expectedVersion: 1 },
		);
		expect(next?.version).toBe(2);
		expect(next?.updatedBy).toBe('editor');
		expect(next?.name).toBe('versioned 2');
		const conflict = a.update(row.id, { name: 'late' }, { expectedVersion: 1 });
		await expect(conflict).rejects.toBeInstanceOf(VersionConflictError);
		await expect(conflict).rejects.toMatchObject({
			code: 'version-conflict',
			expectedVersion: 1,
			actualVersion: 2,
		});
		const caught = await conflict.catch((error: unknown) => error);
		expect(isSqlError(caught, 'version-conflict')).toBe(true);
		if (isSqlError(caught, 'version-conflict'))
			expect(caught.actualVersion).toBe(2);
		expect(
			await a.update(Bun.randomUUIDv7(), { name: 'x' }, { expectedVersion: 1 }),
		).toBeUndefined();
		await expect(
			a.update(row.id, { organisationId: B } as never),
		).rejects.toMatchObject({
			code: 'invalid-usage',
			message: expect.stringMatching(/managed/),
		});
		expect((await a.update(row.id, { name: 'plain' }))?.version).toBe(3);
	});

	test('soft delete hides, restore brings back, children follow', async () => {
		const db = app();
		const a = repo(db).scoped(A, 'cleaner');
		const ta = taskRepo(db).scoped(A);
		const p = await a.insert({ name: 'with tasks' });
		const t1 = await ta.insert({ projectId: p.id, title: 't1' });
		const t2 = await ta.insert({ projectId: p.id, title: 't2' });
		const early = await ta.insert({ projectId: p.id, title: 'gone before' });
		await ta.softDelete(early.id);

		const deleted = await a.softDelete(p.id);
		expect(deleted?.deletedAt).toBeInstanceOf(Date);
		expect(deleted?.deletedBy).toBe('cleaner');
		expect(await a.findById(p.id)).toBeUndefined();
		expect(await a.findById(p.id, { withDeleted: true })).toBeDefined();
		expect(await ta.findById(t1.id)).toBeUndefined();
		const hidden = await ta.find({
			where: eq(tasks.projectId, p.id),
			withDeleted: true,
		});
		expect(hidden.filter((r) => r.deletedAt !== null)).toHaveLength(3);
		expect(await a.softDelete(p.id)).toBeUndefined();

		const back = await a.restore(p.id);
		expect(back?.deletedAt).toBeNull();
		expect(await a.findById(p.id)).toBeDefined();
		expect(
			(await ta.find({ where: { projectId: p.id } })).map((r) => r.id).sort(),
		).toEqual([t1.id, t2.id].sort());
		// the task deleted on its own stays deleted
		expect(await ta.findById(early.id)).toBeUndefined();
		expect(await a.restore(p.id)).toBeUndefined();
	});

	test('another tenant cannot soft delete, restore or hard delete', async () => {
		const db = app();
		const row = await repo(db).scoped(A).insert({ name: 'mine' });
		const b = repo(db).scoped(B);
		expect(await b.softDelete(row.id)).toBeUndefined();
		expect(await b.hardDelete(row.id)).toBe(false);
		expect(await repo(db).scoped(A).hardDelete(row.id)).toBe(true);
	});

	test('insertMany and a transaction share the scope', async () => {
		const db = app();
		const rows = await db.transaction(async (tx) => {
			const a = tx.repository(projects).scoped(A);
			return a.insertMany([{ name: 'm1' }, { name: 'm2' }]);
		});
		expect(rows).toHaveLength(2);
		expect(await repo(db).scoped(A).insertMany([])).toEqual([]);
	});

	test('connections page forward and back, stable over ties', async () => {
		const c = repo(app()).scoped(C, 'pager');
		for (const name of ['a', 'a', 'b', 'b', 'b', 'c', 'd'])
			await c.insert({ name });
		const order = [['name', 'asc']] as const;
		const everything = await c.find({ orderBy: [...order, 'id'] });
		expect(everything).toHaveLength(7);

		const seen: string[] = [];
		let after: string | undefined;
		let pages = 0;
		for (;;) {
			const page = await c.connection({ first: 3, after, orderBy: order });
			pages++;
			seen.push(...page.edges.map((e) => e.node.id));
			if (!page.pageInfo.hasNextPage) break;
			after = page.pageInfo.endCursor ?? undefined;
		}
		expect(pages).toBe(3);
		expect(seen).toEqual(everything.map((r) => r.id));

		const last = await c.connection({ last: 3, orderBy: order });
		expect(last.edges.map((e) => e.node.id)).toEqual(
			everything.slice(4).map((r) => r.id),
		);
		expect(last.pageInfo.hasPreviousPage).toBe(true);
		expect(last.pageInfo.hasNextPage).toBe(false);
		const before = await c.connection({
			last: 3,
			before: last.pageInfo.startCursor ?? '',
			orderBy: order,
		});
		expect(before.edges.map((e) => e.node.id)).toEqual(
			everything.slice(1, 4).map((r) => r.id),
		);
		expect(before.pageInfo.hasNextPage).toBe(true);

		const desc = await c.connection({ first: 2, orderBy: [['name', 'desc']] });
		expect(desc.edges.map((e) => e.node.name)).toEqual(['d', 'c']);
		expect(desc.pageInfo.hasPreviousPage).toBe(false);
		const empty = await c.connection({
			first: 5,
			after: last.pageInfo.endCursor ?? '',
			orderBy: order,
		});
		expect(empty.edges).toEqual([]);
		expect(empty.pageInfo.endCursor).toBeNull();

		await expect(c.connection({ first: 1, last: 1 })).rejects.toBeInstanceOf(
			UsageError,
		);
		await expect(
			c.connection({ first: 1, after: 'garbage' }),
		).rejects.toBeInstanceOf(InvalidCursorError);
		const cursor = desc.pageInfo.endCursor ?? '';
		await expect(
			c.connection({ first: 1, orderBy: ['name', 'rank'], after: cursor }),
		).rejects.toBeInstanceOf(InvalidCursorError);
	});

	test('a connection orders by a date column across a cursor', async () => {
		const c = repo(app()).scoped(D);
		for (let i = 0; i < 4; i++) await c.insert({ name: `d${i}` });
		const page = await c.connection({
			first: 2,
			orderBy: [['createdAt', 'desc']],
		});
		const next = await c.connection({
			first: 2,
			after: page.pageInfo.endCursor ?? '',
			orderBy: [['createdAt', 'desc']],
		});
		const ids = [...page.edges, ...next.edges].map((e) => e.node.id);
		expect(new Set(ids).size).toBe(4);
		expect(next.pageInfo.hasNextPage).toBe(false);
	});

	test('a table without a tenant works unscoped', async () => {
		const n = app().repository(notes);
		const row = await n.insert({ body: 'hello' });
		expect((await n.findById(row.id))?.body).toBe('hello');
		expect((await n.update(row.id, { body: 'bye' }))?.body).toBe('bye');
		expect(await n.hardDelete(row.id)).toBe(true);
	});

	test('an undefined where value throws instead of matching any row', async () => {
		const a = repo(app()).scoped(A);
		await a.insert({ name: 'undef-target' });
		const where = { name: undefined } as never;
		await expect(a.findOne(where)).rejects.toBeInstanceOf(UsageError);
		await expect(a.find({ where })).rejects.toBeInstanceOf(UsageError);
		await expect(a.findOne({ deletedAt: null })).resolves.toBeDefined();
	});

	test('close', async () => {
		for (const db of apps) await db.close();
	});
});
