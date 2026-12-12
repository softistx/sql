import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { isSqlError } from '../errors';
import { createDb } from './db';
import { requireDatabase, testUrl } from './test-database';

const available = await requireDatabase('connection specs');

describe.skipIf(!available)('connection (PostgreSQL)', () => {
	const db = createDb(testUrl);

	beforeAll(async () => {
		await db.query('drop table if exists sql_conn_child, sql_conn_t');
		await db.query(
			`create table sql_conn_t (
				id int primary key,
				a int,
				b int,
				name text not null default 'n',
				n int not null default 0,
				constraint sql_conn_t_ab unique (a, b),
				constraint sql_conn_t_pos check (n >= 0)
			)`,
		);
		await db.query(
			'create table sql_conn_child (id int primary key, parent int constraint sql_conn_child_fk references sql_conn_t(id))',
		);
	});
	afterAll(async () => {
		await db.query('drop table if exists sql_conn_child, sql_conn_t');
		await db.close();
	});

	const count = async () =>
		Number(
			(await db.query<{ c: string }>('select count(*) as c from sql_conn_t'))[0]
				?.c,
		);
	const clear = () =>
		db.query('delete from sql_conn_child; delete from sql_conn_t');

	test('query binds parameters', async () => {
		const rows = await db.query<{ v: number }>('select $1::int as v', [41]);
		expect(rows[0]?.v).toBe(41);
	});

	describe('transactions', () => {
		test('commit and rollback', async () => {
			await clear();
			await db.transaction((tx) =>
				tx.query('insert into sql_conn_t (id) values (1)'),
			);
			expect(await count()).toBe(1);
			await expect(
				db.transaction(async (tx) => {
					await tx.query('insert into sql_conn_t (id) values (2)');
					throw new Error('stop');
				}),
			).rejects.toThrow('stop');
			expect(await count()).toBe(1);
		});

		test('an inner failure rolls back its savepoint and leaves the outer alive', async () => {
			await clear();
			await db.transaction(async (tx) => {
				await tx.query('insert into sql_conn_t (id) values (1)');
				await expect(
					tx.transaction(async (inner) => {
						await inner.query('insert into sql_conn_t (id) values (2)');
						await inner.transaction(async (deep) => {
							await deep.query('insert into sql_conn_t (id) values (3)');
						});
						throw new Error('inner');
					}),
				).rejects.toThrow('inner');
				await tx.query('insert into sql_conn_t (id) values (4)');
			});
			const ids = await db.query<{ id: number }>(
				'select id from sql_conn_t order by id',
			);
			expect(ids.map((r) => r.id)).toEqual([1, 4]);
		});

		test('a caught database error inside a savepoint does not abort the outer', async () => {
			await clear();
			await db.transaction(async (tx) => {
				await tx.query('insert into sql_conn_t (id) values (1)');
				const failure = await tx
					.transaction((inner) =>
						inner.query('insert into sql_conn_t (id) values (1)'),
					)
					.catch((e: unknown) => e);
				expect(isSqlError(failure, 'unique-violation')).toBe(true);
				await tx.query('insert into sql_conn_t (id) values (2)');
			});
			expect(await count()).toBe(2);
		});

		test('released savepoints keep their work', async () => {
			await clear();
			await db.transaction(async (tx) => {
				await tx.transaction((a) =>
					a.query('insert into sql_conn_t (id) values (1)'),
				);
				await tx.transaction((b) =>
					b.query('insert into sql_conn_t (id) values (2)'),
				);
			});
			expect(await count()).toBe(2);
		});

		test('isolation level applies', async () => {
			const level = await db.transaction(
				async (tx) =>
					(
						await tx.query<{ l: string }>(
							"select current_setting('transaction_isolation') as l",
						)
					)[0]?.l,
				{ isolation: 'serializable' },
			);
			expect(level).toBe('serializable');
		});

		test('setLocal is bound and scoped to the transaction', async () => {
			const inside = await db.transaction(async (tx) => {
				await tx.setLocal('app.tenant', "o'brien'; drop table sql_conn_t; --");
				return (
					await tx.query<{ v: string }>(
						"select current_setting('app.tenant') as v",
					)
				)[0]?.v;
			});
			expect(inside).toBe("o'brien'; drop table sql_conn_t; --");
			const after = await db.query<{ v: string | null }>(
				"select current_setting('app.tenant', true) as v",
			);
			expect(after[0]?.v ?? '').toBe('');
		});
	});

	describe('retry', () => {
		test('retries a serialization failure and then succeeds', async () => {
			await clear();
			await db.query('insert into sql_conn_t (id, n) values (1, 0)');
			let attempts = 0;
			await db.transaction(
				async (tx) => {
					attempts++;
					await tx.query('select n from sql_conn_t where id = 1');
					if (attempts === 1)
						await db.query('update sql_conn_t set n = 10 where id = 1');
					await tx.query('update sql_conn_t set n = n + 1 where id = 1');
				},
				{ isolation: 'serializable', retry: { attempts: 3, baseDelayMs: 1 } },
			);
			expect(attempts).toBe(2);
			expect(
				(await db.query<{ n: number }>('select n from sql_conn_t'))[0]?.n,
			).toBe(11);
		});

		test('without retry the failure surfaces as a typed error', async () => {
			await clear();
			await db.query('insert into sql_conn_t (id) values (1)');
			const failure = await db
				.transaction(
					async (tx) => {
						await tx.query('select n from sql_conn_t where id = 1');
						await db.query('update sql_conn_t set n = 5 where id = 1');
						await tx.query('update sql_conn_t set n = n + 1 where id = 1');
					},
					{ isolation: 'serializable' },
				)
				.catch((e: unknown) => e);
			expect(isSqlError(failure, 'serialization-failure')).toBe(true);
		});

		test('gives up after the bounded attempts', async () => {
			await clear();
			await db.query('insert into sql_conn_t (id) values (1)');
			let attempts = 0;
			const failure = await db
				.transaction(
					async (tx) => {
						attempts++;
						await tx.query('select n from sql_conn_t where id = 1');
						await db.query('update sql_conn_t set n = n + 1 where id = 1');
						await tx.query('update sql_conn_t set n = n + 1 where id = 1');
					},
					{ isolation: 'serializable', retry: { attempts: 2, baseDelayMs: 1 } },
				)
				.catch((e: unknown) => e);
			expect(attempts).toBe(2);
			expect(isSqlError(failure, 'serialization-failure')).toBe(true);
		});

		test('does not retry other errors', async () => {
			let attempts = 0;
			await db
				.transaction(
					async () => {
						attempts++;
						throw new Error('nope');
					},
					{ retry: true },
				)
				.catch(() => undefined);
			expect(attempts).toBe(1);
		});

		test('maps a deadlock', async () => {
			await clear();
			await db.query('insert into sql_conn_t (id) values (1), (2)');
			const hold = (first: number, second: number) =>
				db.transaction(async (tx) => {
					await tx.query('select 1 from sql_conn_t where id = $1 for update', [
						first,
					]);
					await Bun.sleep(300);
					await tx.query('select 1 from sql_conn_t where id = $1 for update', [
						second,
					]);
				});
			const results = await Promise.allSettled([hold(1, 2), hold(2, 1)]);
			const rejected = results.filter((r) => r.status === 'rejected');
			expect(rejected).toHaveLength(1);
			expect(
				isSqlError(
					(rejected[0] as PromiseRejectedResult).reason,
					'deadlock-detected',
				),
			).toBe(true);
		});
	});

	describe('error mapping', () => {
		test('unique violation with constraint and columns', async () => {
			await clear();
			await db.query('insert into sql_conn_t (id, a, b) values (1, 1, 2)');
			const failure = await db
				.query('insert into sql_conn_t (id, a, b) values (2, 1, 2)')
				.catch((e: unknown) => e);
			expect(isSqlError(failure, 'unique-violation')).toBe(true);
			const e = failure as {
				constraint: string;
				columns: string[];
				table: string;
				sqlState: string;
			};
			expect(e.constraint).toBe('sql_conn_t_ab');
			expect(e.columns).toEqual(['a', 'b']);
			expect(e.table).toBe('sql_conn_t');
			expect(e.sqlState).toBe('23505');
		});

		test('foreign key violation', async () => {
			await clear();
			const failure = await db
				.query('insert into sql_conn_child (id, parent) values (1, 99)')
				.catch((e: unknown) => e);
			expect(isSqlError(failure, 'foreign-key-violation')).toBe(true);
			expect((failure as { constraint: string }).constraint).toBe(
				'sql_conn_child_fk',
			);
		});

		test('not null violation', async () => {
			const failure = await db
				.query('insert into sql_conn_t (id, name) values (1, null)')
				.catch((e: unknown) => e);
			expect(isSqlError(failure, 'not-null-violation')).toBe(true);
			expect((failure as { column: string }).column).toBe('name');
		});

		test('check violation', async () => {
			const failure = await db
				.query('insert into sql_conn_t (id, n) values (1, -1)')
				.catch((e: unknown) => e);
			expect(isSqlError(failure, 'check-violation')).toBe(true);
			expect((failure as { constraint: string }).constraint).toBe(
				'sql_conn_t_pos',
			);
		});

		test('any other server error is a DatabaseError', async () => {
			const failure = await db
				.query('select * from sql_conn_missing')
				.catch((e: unknown) => e);
			expect(isSqlError(failure, 'database-error')).toBe(true);
			expect((failure as { sqlState: string }).sqlState).toBe('42P01');
		});
	});

	test('transaction({ tenant }) sets app.tenant before the callback runs', async () => {
		const seen = await db.transaction(
			async (tx) => {
				const rows = await tx.query<{ v: string }>(
					"select current_setting('app.tenant', true) as v",
				);
				return rows[0]?.v;
			},
			{ tenant: 'tenant-42' },
		);
		expect(seen).toBe('tenant-42');
		const after = await db.query<{ v: string | null }>(
			"select current_setting('app.tenant', true) as v",
		);
		expect(after[0]?.v ?? '').toBe('');
	});
});
