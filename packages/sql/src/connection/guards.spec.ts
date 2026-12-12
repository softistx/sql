import { describe, expect, test } from 'bun:test';
import { isSqlError, UsageError } from '../errors';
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
	'one tenant per transaction, savepoint queue, jsonb',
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

		const codeOf = (error: unknown): unknown =>
			isSqlError(error) ? error.code : error;
		const failure = (query: PromiseLike<unknown>): Promise<unknown> =>
			Promise.resolve(query).catch(codeOf);

		test('scoped(A) on a transaction of tenant B throws tenant-mismatch and leaves B', async () => {
			const db = await app();
			const seen = await db.transaction(
				async (tx) => {
					const viaScoped = await failure(tx.scoped(A).find(projects));
					const viaRepo = await failure(
						tx.repository(projects).scoped(A).find(),
					);
					return { viaScoped, viaRepo, after: await tenantOf(tx) };
				},
				{ tenant: B },
			);
			expect(seen).toEqual({
				viaScoped: 'tenant-mismatch',
				viaRepo: 'tenant-mismatch',
				after: B,
			});
		});

		test('the tenant-mismatch error is a UsageError that names both tenants', async () => {
			const db = await app();
			const error = await db
				.transaction(async (tx) => tx.scoped(A).find(projects), { tenant: B })
				.then(
					() => undefined,
					(e: unknown) => e,
				);
			expect(error).toBeInstanceOf(UsageError);
			expect(isSqlError(error, 'tenant-mismatch')).toBe(true);
			expect((error as Error).message).toContain(A);
			expect((error as Error).message).toContain(B);
		});

		test('scoped(B) on a transaction of tenant B is a no-op', async () => {
			const db = await app();
			const seen = await db.transaction(
				async (tx) => {
					const [one, two] = await Promise.all([
						tx.scoped(B).find(projects),
						tx.repository(projects).scoped(B).find(),
					]);
					return {
						names: [one, two].map((rows) => rows.map((p) => p.name)),
						after: await tenantOf(tx),
					};
				},
				{ tenant: B },
			);
			expect(seen).toEqual({ names: [['beta'], ['beta']], after: B });
		});

		test('on a transaction with no tenant the first scoped call sets it for good', async () => {
			const db = await app();
			const seen = await db.transaction(async (tx) => {
				const before = await tenantOf(tx);
				const mine = await tx.scoped(A).find(projects);
				const sticky = await tenantOf(tx);
				const other = await failure(tx.scoped(B).find(projects));
				const plain = await tx.query<{ name: string }>(
					'select name from projects',
				);
				return {
					before,
					names: mine.map((p) => p.name),
					sticky,
					other,
					plain: plain.map((p) => p.name),
				};
			});
			expect(seen).toEqual({
				before: '',
				names: ['alpha'],
				sticky: A,
				other: 'tenant-mismatch',
				plain: ['alpha'],
			});
		});

		test('parallel scoped calls on one tx agree on one tenant or refuse the other', async () => {
			const db = await app();
			const result = await db.transaction(async (tx) => {
				const same = await Promise.all([
					tx.scoped(A).find(projects),
					tx.repository(projects).scoped(A).find(),
					tx.scoped(A).find(projects),
				]);
				return same.map((rows) => rows.map((p) => p.name));
			});
			expect(result).toEqual([['alpha'], ['alpha'], ['alpha']]);
			const mixed = await db.transaction(async (tx) => {
				const settled = await Promise.allSettled([
					tx.scoped(A).find(projects),
					tx.scoped(B).find(projects),
				]);
				return [settled[0].status, settled[1].status, await tenantOf(tx)];
			});
			expect(mixed).toEqual(['fulfilled', 'rejected', A]);
		});

		test('a savepoint that set the tenant and rolled back leaves it free again', async () => {
			const db = await app();
			const out = await db.transaction(async (tx) => {
				await tx
					.transaction(async (inner) => {
						await inner.scoped(A).find(projects);
						throw new Error('undo');
					})
					.catch(() => undefined);
				const afterRollback = await tenantOf(tx);
				const names = (await tx.scoped(B).find(projects)).map((p) => p.name);
				return { afterRollback, names, now: await tenantOf(tx) };
			});
			expect(out).toEqual({ afterRollback: '', names: ['beta'], now: B });
		});

		test('a savepoint that set the tenant and released keeps it for the transaction', async () => {
			const db = await app();
			const out = await db.transaction(async (tx) => {
				await tx.transaction(async (inner) => inner.scoped(A).find(projects));
				const other = await failure(tx.scoped(B).find(projects));
				return { other, now: await tenantOf(tx) };
			});
			expect(out).toEqual({ other: 'tenant-mismatch', now: A });
		});

		test('a tenant set by hand with setLocal is what scoped checks against', async () => {
			const db = await app();
			const out = await db.transaction(async (tx) => {
				await tx.scoped(A).find(projects);
				await tx.setLocal('app.tenant', B);
				const names = (await tx.scoped(B).find(projects)).map((p) => p.name);
				const other = await failure(tx.scoped(A).find(projects));
				return { names, other };
			});
			expect(out).toEqual({ names: ['beta'], other: 'tenant-mismatch' });
		});

		test('a failed tenant read rejects the call and leaves no unhandled rejection', async () => {
			const db = await app();
			const unhandled: unknown[] = [];
			const listener = (reason: unknown) => unhandled.push(reason);
			process.on('unhandledRejection', listener);
			try {
				let first: unknown;
				// The statement aborts the transaction, so its commit fails: expected.
				await db
					.transaction(async (tx) => {
						await tx.query('select 1/0').catch(() => 0);
						first = await failure(tx.scoped(A).find(projects));
					})
					.catch(() => undefined);
				await Bun.sleep(20);
				expect(typeof first).toBe('string');
				expect(unhandled).toEqual([]);
			} finally {
				process.off('unhandledRejection', listener);
			}
		});

		test('an atomic repository call sets, accepts or refuses the tx tenant', async () => {
			const db = await app();
			const out = await db.transaction(async (tx) => {
				const set = await tx
					.repository(projects)
					.scoped(A)
					.update(id(1), { name: 'alpha 2' });
				const same = await tx
					.repository(projects)
					.scoped(A)
					.update(id(1), { name: 'alpha 3' });
				const other = await failure(
					tx.repository(projects).scoped(B).update(id(2), { name: 'nope' }),
				);
				return {
					set: set?.name,
					same: same?.name,
					other,
					now: await tenantOf(tx),
				};
			});
			expect(out).toEqual({
				set: 'alpha 2',
				same: 'alpha 3',
				other: 'tenant-mismatch',
				now: A,
			});
			const fixed = await db.transaction(
				async (tx) =>
					(
						await tx
							.repository(projects)
							.scoped(A)
							.update(id(1), { name: 'alpha' })
					)?.name,
				{ tenant: A },
			);
			expect(fixed).toBe('alpha');
		});

		test('a plain query beside a scoped call on one tx sees the tx tenant', async () => {
			const db = await app();
			const seen = await db.transaction(
				async (tx) => {
					const [plain, scoped, again] = await Promise.all([
						tx.query<{ v: string }>(
							"select current_setting('app.tenant', true) as v",
						),
						tx.scoped(B).find(projects),
						tx.query<{ v: string }>(
							"select current_setting('app.tenant', true) as v",
						),
					]);
					return [plain[0]?.v, scoped.map((p) => p.name), again[0]?.v];
				},
				{ tenant: B },
			);
			expect(seen).toEqual([B, ['beta'], B]);
		});

		test('a shared loader used outside and inside a savepoint resolves', async () => {
			const db = await app();
			const names = await db.transaction(
				async (tx) => {
					const loader = tx.loader(projects, projects.id);
					const [outside, inside] = await Promise.all([
						loader.load(id(1)),
						tx.transaction(async () => loader.load(id(2))),
					]);
					return [outside?.name, inside?.name];
				},
				{ tenant: A },
			);
			expect(names).toEqual(['alpha', undefined]);
		}, 2000);

		test('a statement awaited inside a savepoint callback resolves', async () => {
			const db = await app();
			const n = await db.transaction(async (tx) => {
				let p: Promise<unknown[]> | undefined;
				const sp = tx.transaction(async () => {
					await Bun.sleep(10);
					return p;
				});
				p = tx.query('select 1 as n');
				return (await sp)?.length;
			});
			expect(n).toBe(1);
		}, 2000);

		test('a savepoint opened on the outer tx from inside its own savepoint callback throws instead of hanging', async () => {
			const db = await app();
			const outcome = await db.transaction(async (tx) => {
				// A plain statement is not queued: it runs inside the savepoint.
				const plain = await tx.transaction(async () => tx.query('select 1'));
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
				return {
					plain: plain.length,
					nested,
					ok: ok.length,
					after: after.length,
				};
			});
			expect(outcome.plain).toBe(1);
			expect(outcome.nested).toBeInstanceOf(UsageError);
			expect((outcome.nested as Error).message).toContain(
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
					tx.transaction(async (inner) => inner.scoped(A).find(projects)),
				]);
				return [results[0], results[1].map((p) => p.name)];
			});
			expect(out).toEqual(['alpha', ['alpha']]);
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

		test('a bigint inside a jsonb value is a UsageError, not a raw TypeError', async () => {
			const db = await app();
			for (const [body, path] of [
				[10n, '$'],
				[{ count: 10n }, '$.count'],
				[{ a: [1, { b: 10n }] }, '$.a[1].b'],
			] as const) {
				const error = await db
					.insert(documents)
					.values({ id: id(300), body: body as never })
					.then(
						() => undefined,
						(e: unknown) => e,
					);
				expect(error).toBeInstanceOf(UsageError);
				expect((error as Error).message).toContain(`"${path}"`);
			}
		});

		test('JS null in a nullable jsonb column is SQL NULL, not the JSON null', async () => {
			const db = await app();
			await db.insert(documents).values({ id: id(400), body: {}, extra: null });
			const [stored] = await db.query<{ isNull: boolean; kind: string | null }>(
				'select extra is null as "isNull", jsonb_typeof(extra) as kind from documents where id = $1',
				[id(400)],
			);
			expect(stored).toEqual({ isNull: true, kind: null });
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
