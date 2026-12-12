import { describe, expect, test } from 'bun:test';
import { createTestDatabases } from '../testing';
import { createDb, type Db } from './index';
import * as fixtures from './scoped.fixtures';
import { labels, projects, tasks } from './scoped.fixtures';

const ROLE = 'sql_scoped_app';
const dbs = await createTestDatabases({
	schema: fixtures,
	setup: async (db) => {
		await db.query(
			`do $$ begin if not exists (select from pg_roles where rolname = '${ROLE}') then create role ${ROLE} login password '${ROLE}'; end if; end $$`,
		);
		await db.query(`grant all on all tables in schema public to ${ROLE}`);
	},
});

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const id = (n: number) =>
	`018f0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

describe.skipIf(!dbs.available)('db.scoped on PostgreSQL', () => {
	const t = dbs.useTestDb();
	let seeded = false;

	/** The application role: not the owner, so row-level security applies. */
	async function app(): Promise<Db<typeof fixtures>> {
		if (!seeded) {
			seeded = true;
			const q = t.db.query;
			await q(
				`insert into projects (id, organisation_id, name) values ($1, $2, 'alpha'), ($3, $4, 'beta')`,
				[id(1), A, id(2), B],
			);
			await q(
				`insert into tasks (id, organisation_id, project_id, title) values ($1, $2, $3, 'a1'), ($4, $5, $3, 'foreign task in alpha'), ($6, $5, $7, 'b1')`,
				[id(10), A, id(1), id(11), B, id(12), id(2)],
			);
			await q(
				`insert into labels (id, project_id, name) values ($1, $2, 'red'), ($3, $4, 'blue')`,
				[id(20), id(1), id(21), id(2)],
			);
		}
		const u = new URL(t.url);
		u.username = ROLE;
		u.password = ROLE;
		return createDb({ url: u.toString(), schema: fixtures, max: 2 });
	}

	test('filters the root table and passes row-level security without setLocal', async () => {
		const db = await app();
		try {
			const mine = await db.scoped(A).find(projects);
			expect(mine.map((p) => p.name)).toEqual(['alpha']);
			const first = await db.scoped(B).findFirst(projects);
			expect(first?.name).toBe('beta');
		} finally {
			await db.close();
		}
	});

	test('filters related tenant tables and leaves non-tenant tables untouched', async () => {
		const db = await app();
		try {
			const [alpha] = await db
				.scoped(A)
				.find(projects, { with: { tasks: true, labels: true } });
			expect(alpha?.tasks.map((x) => x.title)).toEqual(['a1']);
			expect(alpha?.labels.map((x) => x.name)).toEqual(['red']);
			const crossing = await db
				.scoped(B)
				.find(tasks, { with: { project: true }, orderBy: { title: 'asc' } })
				.all({ validate: false });
			// The task of B inside A's project: A's project is not reachable from B.
			expect(
				crossing.map((x): [string, string | undefined] => [
					x.title,
					x.project?.name,
				]),
			).toEqual([
				['b1', 'beta'],
				['foreign task in alpha', undefined],
			]);
			const sql = db
				.scoped(A)
				.find(projects, { with: { tasks: true } })
				.toSQL();
			expect(sql.text).toContain('organisation_id');
		} finally {
			await db.close();
		}
	});

	test('loader is scoped', async () => {
		const db = await app();
		try {
			const loader = db.scoped(A).loader(tasks, tasks.projectId);
			const rows = await loader.loadAll(id(1));
			expect(rows.map((r) => r.title)).toEqual(['a1']);
			const names = db.scoped(A).loader(labels, labels.projectId);
			expect((await names.loadAll(id(1))).map((l) => l.name)).toEqual(['red']);
		} finally {
			await db.close();
		}
	});

	test('tx.scoped works inside a transaction', async () => {
		const db = await app();
		try {
			const names = await db.transaction(async (tx) => {
				const rows = await tx
					.scoped(B)
					.find(projects, { with: { tasks: true } });
				return rows.map((p) => [p.name, p.tasks.length]);
			});
			expect(names).toEqual([['beta', 1]]);
		} finally {
			await db.close();
		}
	});

	test('plain find relies on row-level security alone', async () => {
		const db = await app();
		try {
			await expect(db.find(projects).all()).rejects.toThrow();
		} finally {
			await db.close();
		}
	});
});
