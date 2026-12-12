import { describe, expect, test } from 'bun:test';
import { UsageError } from '../errors';
import { and, eq } from '../query';
import { createTestDatabases } from '../testing';
import * as fixtures from './guards.fixtures';
import { documents, projects } from './guards.fixtures';
import { createDb, type Db } from './index';

const ROLE = 'sql_guards_app';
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

describe.skipIf(!dbs.available)(
	'tenant restore, savepoint queue, jsonb',
	() => {
		const t = dbs.useTestDb();
		const dbsOpened: Db<typeof fixtures>[] = [];

		async function app(): Promise<Db<typeof fixtures>> {
			await t.db.query(
				`insert into projects (id, organisation_id, name) values ($1, $2, 'alpha'), ($3, $4, 'beta') on conflict do nothing`,
				[id(1), A, id(2), B],
			);
			const u = new URL(t.url);
			u.username = ROLE;
			u.password = ROLE;
			const db = createDb({ url: u.toString(), schema: fixtures, max: 2 });
			dbsOpened.push(db);
			return db;
		}

		const tenantOf = async (tx: {
			query<T>(text: string): Promise<T[]>;
		}): Promise<string> =>
			(
				await tx.query<{ v: string | null }>(
					"select current_setting('app.tenant', true) as v",
				)
			)[0]?.v ?? '';

		test('scoped(A) inside a transaction on tenant B restores B afterwards', async () => {
			const db = await app();
			const seen = await db.transaction(
				async (tx) => {
					const mine = await tx.scoped(A).find(projects);
					return { names: mine.map((p) => p.name), after: await tenantOf(tx) };
				},
				{ tenant: B },
			);
			expect(seen).toEqual({ names: ['alpha'], after: B });
		});

		test('scoped inside a transaction with no tenant leaves it unset', async () => {
			const db = await app();
			const after = await db.transaction(async (tx) => {
				await tx.scoped(A).find(projects);
				return tenantOf(tx);
			});
			expect(after).toBe('');
		});

		test('a repository call inside a transaction restores the tenant too', async () => {
			const db = await app();
			const seen = await db.transaction(
				async (tx) => {
					const rows = await tx.repository(projects).scoped(A).find();
					return { names: rows.map((p) => p.name), after: await tenantOf(tx) };
				},
				{ tenant: B },
			);
			expect(seen).toEqual({ names: ['alpha'], after: B });
		});

		test('Promise.all of scoped and repository calls on one tx is safe', async () => {
			const db = await app();
			const result = await db.transaction(
				async (tx) => {
					const [a, b, c, d, e] = await Promise.all([
						tx.scoped(A).find(projects),
						tx.scoped(B).find(projects),
						tx.repository(projects).scoped(A).find(),
						tx.repository(projects).scoped(B).find(),
						tx.scoped(A).find(projects),
					]);
					return {
						names: [a, b, c, d, e].map((rows) => rows.map((p) => p.name)),
						after: await tenantOf(tx),
					};
				},
				{ tenant: B },
			);
			expect(result).toEqual({
				names: [['alpha'], ['beta'], ['alpha'], ['beta'], ['alpha']],
				after: B,
			});
		});

		test('a plain query beside a scoped call on one tx sees the tx tenant', async () => {
			const db = await app();
			const seen = await db.transaction(
				async (tx) => {
					const [plain, scoped, again] = await Promise.all([
						tx.query<{ v: string }>(
							"select current_setting('app.tenant', true) as v",
						),
						tx.scoped(A).find(projects),
						tx.query<{ v: string }>(
							"select current_setting('app.tenant', true) as v",
						),
					]);
					return [plain[0]?.v, scoped.map((p) => p.name), again[0]?.v];
				},
				{ tenant: B },
			);
			expect(seen).toEqual([B, ['alpha'], B]);
		});

		test('the outer tx used inside its own savepoint callback throws instead of hanging', async () => {
			const db = await app();
			const outcome = await db.transaction(async (tx) => {
				const inSavepoint = await tx
					.transaction(async () => tx.query('select 1'))
					.then(
						() => 'resolved',
						(error: unknown) => error,
					);
				const nested = await tx
					.transaction(async () => tx.transaction(async () => 1))
					.then(
						() => 'resolved',
						(error: unknown) => error,
					);
				// The handle the callback receives still works, and so does the outer one afterwards.
				const ok = await tx.transaction((inner) =>
					inner.query('select 1 as n'),
				);
				const after = await tx.query('select 2 as n');
				return { inSavepoint, nested, ok: ok.length, after: after.length };
			});
			expect(outcome.inSavepoint).toBeInstanceOf(UsageError);
			expect(outcome.nested).toBeInstanceOf(UsageError);
			expect((outcome.inSavepoint as Error).message).toContain(
				'use the handle the savepoint callback receives',
			);
			expect(outcome.ok).toBe(1);
			expect(outcome.after).toBe(1);
		}, 2000);

		test('a nested transaction that opens another on its own tx does not deadlock', async () => {
			const db = await app();
			const out = await db.transaction(async (tx) => {
				const results = await Promise.all([
					tx.transaction(async (inner) => {
						const [row] = await inner.scoped(A).find(projects);
						return inner.transaction(async () => row?.name);
					}),
					tx.transaction(async (inner) => inner.scoped(B).find(projects)),
				]);
				return [results[0], results[1].map((p) => p.name)];
			});
			expect(out).toEqual(['alpha', ['beta']]);
		});

		test('a failing savepoint in the queue does not stop the next one', async () => {
			const db = await app();
			const out = await db.transaction(async (tx) => {
				const failing = tx.transaction(async () => {
					throw new Error('inner');
				});
				const next = tx.transaction(async (inner) =>
					inner.query('select 1 as n'),
				);
				const [first, second] = await Promise.allSettled([failing, next]);
				return [first.status, second.status];
			});
			expect(out).toEqual(['rejected', 'fulfilled']);
		});

		test('jsonb values round-trip as themselves', async () => {
			const db = await app();
			const values: unknown[] = [
				'plain',
				'{"a":1}',
				'null',
				'',
				5,
				true,
				[1, 'a'],
				{ nested: { ok: true } },
			];
			for (const [i, body] of values.entries()) {
				const [row] = await db
					.insert(documents)
					.values({ id: id(100 + i), body })
					.returning();
				expect(row?.body).toEqual(body as never);
				const [stored] = await db.query<{ body: unknown; kind: string }>(
					'select body, jsonb_typeof(body) as kind from documents where id = $1',
					[id(100 + i)],
				);
				expect(stored?.body).toEqual(body);
				expect(stored?.kind).toBe(
					Array.isArray(body)
						? 'array'
						: body === null
							? 'null'
							: typeof body === 'object'
								? 'object'
								: typeof body === 'string'
									? 'string'
									: typeof body === 'number'
										? 'number'
										: 'boolean',
				);
			}
		});

		test('a jsonb update stores a string as a string', async () => {
			const db = await app();
			await db.insert(documents).values({ id: id(200), body: {} });
			await db
				.update(documents)
				.set({ body: '{"a":1}' })
				.where(and(eqId(200)));
			const [row] = await db.select().from(documents).where(eqId(200));
			expect(row?.body).toBe('{"a":1}');
		});

		test('an unknown isolation level is refused before it reaches SQL', async () => {
			const db = await app();
			await expect(
				db.transaction(async () => 1, {
					isolation: 'read committed; drop table projects' as never,
				}),
			).rejects.toBeInstanceOf(UsageError);
		});

		test('close', async () => {
			for (const db of dbsOpened) await db.close();
		});
	},
);

function eqId(n: number) {
	return eq(documents.id, id(n));
}
