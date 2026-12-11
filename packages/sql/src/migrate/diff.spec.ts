import { describe, expect, test } from 'bun:test';
import {
	type ColumnMap,
	enumeration,
	index,
	integer,
	now,
	sqlExpr,
	table,
	text,
	timestamptz,
	unique,
	uuid,
	uuidPrimaryKey,
} from '../schema';
import { orders, organizations } from '../schema/fixtures';
import { diffSnapshots, parseRename, renderSteps } from './diff';
import { emptySnapshot, serializeSnapshot, snapshotOf } from './snapshot';

const sqlOf = (steps: ReturnType<typeof diffSnapshots>) =>
	steps.map((s) => s.sql);

describe('snapshot', () => {
	test('is deterministic and describes the schema', () => {
		const a = serializeSnapshot(snapshotOf([orders, organizations]));
		const b = serializeSnapshot(snapshotOf([organizations, orders]));
		expect(a).toBe(b);
		const snap = snapshotOf([orders, organizations]);
		const t = snap.tables.find((x) => x.name === 'order_headers');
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
	const base = snapshotOf([
		table('items', {
			id: uuidPrimaryKey(),
			label: text().notNull(),
			qty: integer(),
		}),
	]);
	const items = (cols: ColumnMap, extra = {}) =>
		snapshotOf([table('items', { id: uuidPrimaryKey(), ...cols }, extra)]);

	test('no change, no step', () => {
		expect(diffSnapshots(base, base)).toEqual([]);
	});

	test('create table with constraints, indexes and foreign keys last', () => {
		const sql = sqlOf(
			diffSnapshots(emptySnapshot, snapshotOf([orders, organizations])),
		);
		expect(sql[0]).toContain('create table "order_headers"');
		expect(sql[0]).toContain(
			'constraint "order_headers_pkey" primary key ("id")',
		);
		expect(sql[0]).toContain(`check ("status" in ('open', 'paid', 'void'))`);
		expect(sql[0]).toContain('"total" numeric not null default \'0\'');
		expect(sql[0]).toContain('"created_at" timestamptz not null default now()');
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
		const next = snapshotOf([
			table('items', {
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
			'alter table "items" add column "at" timestamptz default now()',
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
		const next = snapshotOf([]);
		const steps = diffSnapshots(base, next);
		expect(steps.at(-1)).toMatchObject({
			sql: 'drop table "items"',
			destructive: true,
		});
	});

	test('type widening is plain, narrowing is destructive', () => {
		const widen = diffSnapshots(
			snapshotOf([table('t', { n: integer() })]),
			snapshotOf([table('t', { n: text() })]),
		);
		expect(widen[0]).toMatchObject({ destructive: false });
		const narrow = diffSnapshots(
			snapshotOf([table('t', { n: text() })]),
			snapshotOf([table('t', { n: integer() })]),
		);
		expect(narrow[0]).toMatchObject({
			sql: 'alter table "t" alter column "n" type integer using "n"::integer',
			destructive: true,
		});
	});

	test('nullability and defaults', () => {
		const prev = snapshotOf([
			table('t', { a: text(), b: text().notNull().default('x') }),
		]);
		const next = snapshotOf([
			table('t', { a: text().notNull().default('y'), b: text() }),
		]);
		expect(sqlOf(diffSnapshots(prev, next))).toEqual([
			`alter table "t" alter column "a" set default 'y'`,
			'alter table "t" alter column "a" set not null',
			'alter table "t" alter column "b" drop default',
			'alter table "t" alter column "b" drop not null',
		]);
	});

	test('indexes, uniques and enumeration checks change by name', () => {
		const prev = snapshotOf([
			table(
				't',
				{ a: text(), s: enumeration(['x', 'y'] as const) },
				{
					indexes: (c) => [index(c.a)],
				},
			),
		]);
		const next = snapshotOf([
			table(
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
		const parent = table('p', { id: uuidPrimaryKey() });
		const mk = (onDelete: 'cascade' | 'restrict') =>
			snapshotOf([
				parent,
				table('c', { pid: uuid().references(() => parent.id, { onDelete }) }),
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
			snapshotOf([
				table('things', {
					id: uuidPrimaryKey(),
					label: text().notNull(),
					qty: integer(),
				}),
			]),
			{ renames: [parseRename('items=things')] },
		);
		expect(sqlOf(tableRenamed)).toEqual([
			'alter table "items" rename to "things"',
		]);
		expect(() =>
			diffSnapshots(base, next, { renames: [parseRename('items.nope=x')] }),
		).toThrow('matches nothing');
		expect(() => parseRename('bad')).toThrow('Invalid rename');
	});
});

describe('row level security', () => {
	const tenantTable = (withTenant: boolean) =>
		table(
			'docs',
			{ id: uuidPrimaryKey(), organisationId: uuid().notNull() },
			withTenant ? { tenant: 'organisationId' } : {},
		);

	test('a tenant table is created with enable, force and a policy', () => {
		const steps = diffSnapshots(emptySnapshot, snapshotOf([tenantTable(true)]));
		const sqls = sqlOf(steps);
		expect(sqls.some((s) => s.includes('enable row level security'))).toBe(
			true,
		);
		expect(sqls.some((s) => s.includes('force row level security'))).toBe(true);
		const policy = sqls.find((s) => s.startsWith('create policy'));
		expect(policy).toContain('"docs_tenant"');
		expect(policy).toContain("current_setting('app.tenant', true)");
		expect(policy).toContain('nullif');
	});

	test('dropping the option drops the policy and disables RLS', () => {
		const steps = diffSnapshots(
			snapshotOf([tenantTable(true)]),
			snapshotOf([tenantTable(false)]),
		);
		const sqls = sqlOf(steps);
		expect(sqls.some((s) => s.startsWith('drop policy'))).toBe(true);
		expect(sqls.some((s) => s.includes('disable row level security'))).toBe(
			true,
		);
	});

	test('adding the option to an existing table enables it', () => {
		const sqls = sqlOf(
			diffSnapshots(
				snapshotOf([tenantTable(false)]),
				snapshotOf([tenantTable(true)]),
			),
		);
		expect(sqls.some((s) => s.startsWith('create policy'))).toBe(true);
	});

	test('no change emits nothing', () => {
		const a = snapshotOf([tenantTable(true)]);
		expect(diffSnapshots(a, a)).toEqual([]);
	});
});
