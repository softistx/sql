import { describe, expect, test } from 'bun:test';
import { isSqlError } from '../../errors';
import {
	type AnyTable,
	type ColumnMap,
	enumeration,
	index,
	integer,
	now,
	sqlExpr,
	type TableOptions,
	table,
	text,
	timestamptz,
	unique,
	uuid,
	uuidPrimaryKey,
} from '../../schema';
import { orders, organizations } from '../../schema/fixtures';
import { emptySnapshot, serializeSnapshot, snapshotOf } from '../snapshot';
import { diffSnapshots, parseRename, renderSteps } from './index';

/** A table with a forced name, so a spec need not export it from a schema module. */
const tbl = <const C extends ColumnMap>(
	name: string,
	columns: C,
	options: TableOptions<C> = {},
) => table(columns, { ...options, name });

const snap = (tables: readonly AnyTable[]) =>
	snapshotOf(Object.fromEntries(tables.map((t, i) => [`t${i}`, t])));

const sqlOf = (steps: ReturnType<typeof diffSnapshots>) =>
	steps.map((s) => s.sql);

describe('snapshot', () => {
	test('a table name too long for its derived names is refused', () => {
		const make = (name: string) =>
			snapshotOf({ [name]: tbl(name, { id: uuidPrimaryKey() }) });
		const ok = 'a'.repeat(58);
		expect(make(ok).tables[0]?.name).toBe(ok);
		let error: unknown;
		try {
			make('a'.repeat(59));
		} catch (e) {
			error = e;
		}
		expect(isSqlError(error, 'invalid-usage')).toBe(true);
		expect((error as Error).message).toContain('59 bytes');
	});

	test('is deterministic and describes the schema', () => {
		const a = serializeSnapshot(snapshotOf({ orders, organizations }));
		const b = serializeSnapshot(snapshotOf({ organizations, orders }));
		expect(a).toBe(b);
		const snapshot = snapshotOf({ orders, organizations });
		const t = snapshot.tables.find((x) => x.name === 'order_headers');
		expect(t?.primaryKey).toEqual(['id']);
		expect(t?.foreignKeys[0]).toMatchObject({
			refTable: 'organizations',
			onDelete: 'cascade',
			onUpdate: 'no action',
		});
		expect(t?.checks[0]?.expression).toBe(
			`"status" in ('open', 'paid', 'void')`,
		);
		expect(t?.indexes.find((i) => i.where !== undefined)?.where).toBe(
			'deleted_at is null',
		);
		expect(t?.columns.find((c) => c.name === 'removed_at')).toBeDefined();
		// A default generated in TypeScript is not a database default.
		expect(t?.columns.find((c) => c.name === 'id')?.default).toBeUndefined();
		expect(t?.columns.find((c) => c.name === 'status')?.default).toBe("'open'");
	});
});

describe('diff', () => {
	const base = snap([
		tbl('items', {
			id: uuidPrimaryKey(),
			label: text().notNull(),
			qty: integer(),
		}),
	]);
	const items = (cols: ColumnMap, extra = {}) =>
		snap([tbl('items', { id: uuidPrimaryKey(), ...cols }, extra)]);

	test('no change, no step', () => {
		expect(diffSnapshots(base, base)).toEqual([]);
	});

	test('create table with constraints, indexes and foreign keys last', () => {
		const sql = sqlOf(
			diffSnapshots(emptySnapshot, snapshotOf({ orders, organizations })),
		);
		expect(sql[0]).toContain('create table "order_headers"');
		expect(sql[0]).toContain(
			'constraint "order_headers_pkey" primary key ("id")',
		);
		expect(sql[0]).toContain(`check ("status" in ('open', 'paid', 'void'))`);
		expect(sql[0]).toContain('"total" numeric not null default \'0\'');
		expect(sql[0]).toContain(
			'"created_at" timestamptz not null default date_trunc(\'milliseconds\', now())',
		);
		expect(sql).toContain(
			'create unique index "order_headers_organization_id_number_key" on "order_headers" ("organization_id", "number")',
		);
		expect(sql).toContain(
			'create index "order_headers_created_at_idx" on "order_headers" ("created_at") where deleted_at is null',
		);
		const fk = sql.findIndex((s) => s.includes('foreign key'));
		expect(fk).toBeGreaterThan(
			sql.findIndex((s) => s.includes('create index')),
		);
		expect(sql[fk]).toContain(
			'references "organizations" ("id") on delete cascade on update no action',
		);
	});

	test('add column; not null without default is flagged', () => {
		const next = snap([
			tbl('items', {
				id: uuidPrimaryKey(),
				label: text().notNull(),
				qty: integer(),
				note: text().notNull(),
				at: timestamptz().default(now()),
			}),
		]);
		const steps = diffSnapshots(base, next);
		expect(sqlOf(steps)).toEqual([
			'alter table "items" add column "note" text not null',
			`alter table "items" add column "at" timestamptz default date_trunc('milliseconds', now())`,
		]);
		expect(steps[0]?.review).toContain('without a default');
		expect(renderSteps(steps)).toContain('-- REVIEW:');
	});

	test('drop column is commented out unless allowed', () => {
		const next = items({ label: text().notNull() });
		const steps = diffSnapshots(base, next);
		expect(steps).toHaveLength(1);
		expect(steps[0]?.destructive).toBe(true);
		const text1 = renderSteps(steps);
		expect(text1).toContain('-- REVIEW: drops column items.qty');
		expect(text1).toContain('-- alter table "items" drop column "qty";');
		expect(renderSteps(steps, true)).toBe(
			'-- REVIEW: drops column items.qty and its data\nalter table "items" drop column "qty";\n',
		);
	});

	test('drop table is destructive and goes last', () => {
		const next = snap([]);
		const steps = diffSnapshots(base, next);
		expect(steps.at(-1)).toMatchObject({
			sql: 'drop table "items"',
			destructive: true,
		});
	});

	test('type widening is plain, narrowing is destructive', () => {
		const widen = diffSnapshots(
			snap([tbl('t', { n: integer() })]),
			snap([tbl('t', { n: text() })]),
		);
		expect(widen[0]).toMatchObject({ destructive: false });
		const narrow = diffSnapshots(
			snap([tbl('t', { n: text() })]),
			snap([tbl('t', { n: integer() })]),
		);
		expect(narrow[0]).toMatchObject({
			sql: 'alter table "t" alter column "n" type integer using "n"::integer',
			destructive: true,
		});
	});

	test('nullability and defaults', () => {
		const prev = snap([
			tbl('t', { a: text(), b: text().notNull().default('x') }),
		]);
		const next = snap([
			tbl('t', { a: text().notNull().default('y'), b: text() }),
		]);
		expect(sqlOf(diffSnapshots(prev, next))).toEqual([
			`alter table "t" alter column "a" set default 'y'`,
			'alter table "t" alter column "a" set not null',
			'alter table "t" alter column "b" drop default',
			'alter table "t" alter column "b" drop not null',
		]);
	});

	test('indexes, uniques and enumeration checks change by name', () => {
		const prev = snap([
			tbl(
				't',
				{ a: text(), s: enumeration(['x', 'y'] as const) },
				{
					indexes: (c) => [index(c.a)],
				},
			),
		]);
		const next = snap([
			tbl(
				't',
				{ a: text().unique(), s: enumeration(['x', 'z'] as const) },
				{
					indexes: (c) => [unique(c.a).filter(sqlExpr('a is not null'))],
				},
			),
		]);
		const sql = sqlOf(diffSnapshots(prev, next));
		expect(sql).toContain('drop index "t_a_idx"');
		expect(sql).toContain('alter table "t" drop constraint "t_s_check"');
		expect(sql).toContain(
			'alter table "t" add constraint "t_a_key" unique ("a")',
		);
		expect(sql).toContain(
			`alter table "t" add constraint "t_s_check" check ("s" in ('x', 'z'))`,
		);
		expect(sql).toContain(
			'create unique index "t_a_key" on "t" ("a") where a is not null',
		);
		expect(sql.indexOf('drop index "t_a_idx"')).toBeLessThan(
			sql.findIndex((s) => s.startsWith('create unique index')),
		);
	});

	test('foreign key changes drop then add', () => {
		const parent = tbl('p', { id: uuidPrimaryKey() });
		const mk = (onDelete: 'cascade' | 'restrict') =>
			snap([
				parent,
				tbl('c', { pid: uuid().references(() => parent.id, { onDelete }) }),
			]);
		const sql = sqlOf(diffSnapshots(mk('cascade'), mk('restrict')));
		expect(sql).toEqual([
			'alter table "c" drop constraint "c_pid_fkey"',
			'alter table "c" add constraint "c_pid_fkey" foreign key ("pid") references "p" ("id") on delete restrict on update no action',
		]);
	});

	test('renames only when asked, never guessed', () => {
		const next = items({ title: text().notNull(), qty: integer() });
		const guessed = sqlOf(diffSnapshots(base, next));
		expect(guessed.join('\n')).toContain('add column "title"');
		const renamed = diffSnapshots(base, next, {
			renames: [parseRename('items.label=title')],
		});
		expect(sqlOf(renamed)).toEqual([
			'alter table "items" rename column "label" to "title"',
		]);
		const tableRenamed = diffSnapshots(
			base,
			snap([
				tbl('things', {
					id: uuidPrimaryKey(),
					label: text().notNull(),
					qty: integer(),
				}),
			]),
			{ renames: [parseRename('items=things')] },
		);
		expect(sqlOf(tableRenamed)).toEqual([
			'alter table "items" rename to "things"',
			'alter table "things" rename constraint "items_pkey" to "things_pkey"',
		]);
		expect(() =>
			diffSnapshots(base, next, { renames: [parseRename('items.nope=x')] }),
		).toThrow('matches nothing');
		expect(() => parseRename('bad')).toThrow('Invalid rename');
	});
});

describe('table rename detection', () => {
	const cols = () => ({ id: uuidPrimaryKey(), label: text().notNull() });
	const before = snap([tbl('old_things', cols())]);

	test('a dropped and a created table with the same columns become a rename', () => {
		const steps = diffSnapshots(before, snap([tbl('new_things', cols())]));
		expect(sqlOf(steps)).toEqual([
			'alter table "old_things" rename to "new_things"',
			'alter table "new_things" rename constraint "old_things_pkey" to "new_things_pkey"',
		]);
		expect(steps[0]?.note).toContain('old_things');
		expect(renderSteps(steps)).toContain('-- REVIEW: detected rename');
	});

	test('what is named after the table is renamed with it', () => {
		const make = (name: string, tenant = true) =>
			tbl(
				name,
				{
					id: uuidPrimaryKey(),
					organisationId: uuid().notNull(),
					code: text().notNull().unique(),
					status: enumeration(['open', 'done']).notNull(),
					ownerId: uuid().references(() => organizations.id),
					label: text().notNull(),
				},
				{
					...(tenant ? { tenant: 'organisationId' as const } : {}),
					indexes: (c) => [index(c.label)],
				},
			);
		const prev = snap([make('old_things'), organizations]);
		const next = snap([make('new_things'), organizations]);
		const steps = diffSnapshots(prev, next);
		const sqls = sqlOf(steps);
		expect(sqls).toContain(
			'alter table "new_things" rename constraint "old_things_pkey" to "new_things_pkey"',
		);
		expect(sqls).toContain(
			'alter table "new_things" rename constraint "old_things_code_key" to "new_things_code_key"',
		);
		expect(sqls).toContain(
			'alter table "new_things" rename constraint "old_things_status_check" to "new_things_status_check"',
		);
		expect(sqls).toContain(
			'alter table "new_things" rename constraint "old_things_owner_id_fkey" to "new_things_owner_id_fkey"',
		);
		expect(sqls).toContain(
			'alter index "old_things_label_idx" rename to "new_things_label_idx"',
		);
		expect(sqls).toContain(
			'alter policy "old_things_tenant" on "new_things" rename to "new_things_tenant"',
		);
		// Nothing is dropped or recreated: the rename is the whole migration.
		expect(sqls.join('\n')).not.toMatch(/drop |create /);
	});

	test('a name the author chose is not renamed, even when it starts with the old table name', () => {
		const make = (name: string) =>
			tbl(
				name,
				{ id: uuidPrimaryKey(), label: text().notNull() },
				{
					indexes: (c) => [
						index(c.label).named('users_by_label'),
						index(c.id, c.label),
					],
				},
			);
		const steps = diffSnapshots(snap([make('users')]), snap([make('people')]));
		const sqls = sqlOf(steps);
		expect(sqls).toContain('alter table "users" rename to "people"');
		expect(sqls).toContain(
			'alter index "users_id_label_idx" rename to "people_id_label_idx"',
		);
		expect(sqls.join('\n')).not.toContain('users_by_label');
		expect(sqls.join('\n')).not.toMatch(/drop |create /);
	});

	test('a later diff addresses the renamed pk and policy', () => {
		const make = (name: string, tenant: boolean, pk: 'id' | 'code') =>
			tbl(
				name,
				{
					id: pk === 'id' ? uuidPrimaryKey() : uuid().notNull(),
					organisationId: uuid().notNull(),
					code: pk === 'code' ? text().primaryKey() : text(),
				},
				tenant ? { tenant: 'organisationId' } : {},
			);
		const v1 = snap([make('old_things', true, 'id')]);
		const v2 = snap([make('new_things', true, 'id')]);
		const v3 = snap([make('new_things', false, 'code')]);
		const sqls = sqlOf(diffSnapshots(v2, v3));
		expect(sqls).toContain(
			'alter table "new_things" drop constraint "new_things_pkey"',
		);
		expect(sqls).toContain('drop policy "new_things_tenant" on "new_things"');
		// The snapshot of the renamed table equals the next one, so nothing else differs.
		expect(sqlOf(diffSnapshots(v1, v2)).join('\n')).not.toMatch(
			/drop |create /,
		);
	});

	test('different columns stay a drop and a create', () => {
		const other = tbl('new_things', {
			id: uuidPrimaryKey(),
			label: text().notNull(),
			extra: integer(),
		});
		const sql = sqlOf(diffSnapshots(before, snap([other]))).join('\n');
		expect(sql).toContain('create table "new_things"');
		expect(sql).toContain('drop table "old_things"');
	});

	test('an ambiguous match is not guessed', () => {
		const prev = snap([tbl('a', cols()), tbl('b', cols())]);
		const next = snap([tbl('c', cols()), tbl('d', cols())]);
		expect(sqlOf(diffSnapshots(prev, next)).join('\n')).not.toContain(
			'rename to',
		);
	});
});

describe('row level security', () => {
	const tenantTable = (withTenant: boolean) =>
		tbl(
			'docs',
			{ id: uuidPrimaryKey(), organisationId: uuid().notNull() },
			withTenant ? { tenant: 'organisationId' } : {},
		);

	test('a tenant table is created with enable, force and a policy', () => {
		const steps = diffSnapshots(emptySnapshot, snap([tenantTable(true)]));
		const sqls = sqlOf(steps);
		expect(sqls.some((s) => s.includes('enable row level security'))).toBe(
			true,
		);
		expect(sqls.some((s) => s.includes('force row level security'))).toBe(true);
		const policy = sqls.find((s) => s.startsWith('create policy'));
		expect(policy).toContain('"docs_tenant"');
		expect(policy).toContain('"softistx_sql_tenant"()::uuid');
		expect(policy).not.toContain('current_setting');
		const fn = sqls.find((s) => s.includes('create or replace function'));
		expect(fn).toContain('"softistx_sql_tenant"');
		expect(fn).toContain("errcode = 'TN001'");
		expect(fn).toContain("current_setting('app.tenant', true)");
		expect(sqls.indexOf(fn as string)).toBeLessThan(
			sqls.indexOf(policy as string),
		);
	});

	test('a snapshot that predates the helper gets the function and fresh policies', () => {
		const next = snap([tenantTable(true)]);
		const prev = {
			...next,
			features: undefined,
		} as unknown as typeof next;
		const sqls = sqlOf(diffSnapshots(prev, next));
		expect(sqls[0]).toContain('create or replace function');
		expect(sqls[1]).toBe('drop policy "docs_tenant" on "docs"');
		expect(sqls[2]).toContain('create policy "docs_tenant"');
		expect(sqls).toHaveLength(3);
	});

	test('dropping the option drops the policy and disables RLS', () => {
		const steps = diffSnapshots(
			snap([tenantTable(true)]),
			snap([tenantTable(false)]),
		);
		const sqls = sqlOf(steps);
		expect(sqls.some((s) => s.startsWith('drop policy'))).toBe(true);
		expect(sqls.some((s) => s.includes('disable row level security'))).toBe(
			true,
		);
	});

	test('adding the option to an existing table enables it', () => {
		const sqls = sqlOf(
			diffSnapshots(snap([tenantTable(false)]), snap([tenantTable(true)])),
		);
		expect(sqls.some((s) => s.startsWith('create policy'))).toBe(true);
	});

	test('no change emits nothing', () => {
		const a = snap([tenantTable(true)]);
		expect(diffSnapshots(a, a)).toEqual([]);
	});
});

describe('foreign key indexes', () => {
	const parent = tbl('parents', { id: uuidPrimaryKey() });
	const child = (
		options: Parameters<typeof tbl>[2] = {},
		refOptions: { index?: boolean } = {},
		columns: ColumnMap = {},
	) =>
		tbl(
			'children',
			{
				id: uuidPrimaryKey(),
				parentId: uuid().references(() => parent.id, refOptions),
				...columns,
			},
			options as TableOptions<ColumnMap>,
		);
	const indexNames = (t: AnyTable) =>
		snap([parent, t])
			.tables.find((x) => x.name === 'children')
			?.indexes.map((i) => i.name);

	test('a referencing column gets an index, created by the diff', () => {
		expect(indexNames(child())).toEqual(['children_parent_id_idx']);
		const steps = diffSnapshots(emptySnapshot, snap([parent, child()]));
		expect(sqlOf(steps)).toContain(
			'create index "children_parent_id_idx" on "children" ("parent_id")',
		);
		const before = snap([
			parent,
			tbl('children', {
				id: uuidPrimaryKey(),
				parentId: uuid().references(() => parent.id, { index: false }),
			}),
		]);
		expect(sqlOf(diffSnapshots(before, snap([parent, child()])))).toEqual([
			'create index "children_parent_id_idx" on "children" ("parent_id")',
		]);
	});

	test('index: false opts out', () => {
		expect(indexNames(child({}, { index: false }))).toEqual([]);
	});

	test('a declared index or unique starting with the column is enough', () => {
		const led = tbl(
			'children',
			{
				id: uuidPrimaryKey(),
				parentId: uuid().references(() => parent.id),
				rank: integer(),
			},
			{ indexes: (c) => [index(c.parentId, c.rank)] },
		);
		expect(indexNames(led)).toEqual(['children_parent_id_rank_idx']);
		const second = tbl(
			'children',
			{
				id: uuidPrimaryKey(),
				parentId: uuid().references(() => parent.id),
				rank: integer(),
			},
			{ indexes: (c) => [index(c.rank, c.parentId)] },
		);
		expect(indexNames(second)).toContain('children_parent_id_idx');
		const unique = tbl('children', {
			id: uuidPrimaryKey(),
			parentId: uuid()
				.unique()
				.references(() => parent.id),
		});
		expect(indexNames(unique)).toEqual([]);
		const pk = tbl('children', {
			parentId: uuid()
				.primaryKey()
				.references(() => parent.id),
		});
		expect(indexNames(pk)).toEqual([]);
	});
});
