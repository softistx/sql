import { describe, expect, test } from 'bun:test';
import { orders, organizations } from './fixtures';
import {
	insertSchema,
	metaOf,
	selectSchema,
	toSnakeCase,
	updateSchema,
	uuidv7,
} from './index';

describe('naming', () => {
	test('maps camelCase to snake_case', () => {
		expect(toSnakeCase('organizationId')).toBe('organization_id');
		expect(toSnakeCase('userID')).toBe('user_id');
		expect(toSnakeCase('id')).toBe('id');
	});

	test('tables and columns carry database names, overridable', () => {
		expect(metaOf(orders).dbName).toBe('order_headers');
		expect(orders.organizationId.qualified).toBe(
			'"order_headers"."organization_id"',
		);
		expect(orders.deletedAt.qualified).toBe('"order_headers"."removed_at"');
	});

	test('table keys hold columns only', () => {
		expect(Object.keys(orders)).not.toContain('$name');
		expect(Object.keys(organizations)).toEqual(['id', 'name', 'legalName']);
	});
});

describe('columns and indexes', () => {
	test('metadata: defaults, foreign keys, indexes', () => {
		const columns = metaOf(orders).columns;
		expect(columns.id.meta.primaryKey).toBe(true);
		expect(columns.id.meta.default?.kind).toBe('generate');
		expect(columns.createdAt.meta.default?.kind).toBe('sql');
		expect(columns.status.meta.default).toEqual({
			kind: 'value',
			value: 'open',
		});
		expect(columns.organizationId.meta.references?.options.onDelete).toBe(
			'cascade',
		);
		const [uq, partial] = metaOf(orders).indexes;
		expect(uq?.unique).toBe(true);
		expect(uq?.columns.map((c) => c.dbName)).toEqual([
			'organization_id',
			'number',
		]);
		expect(partial?.where?.text).toBe('deleted_at is null');
	});

	test('uuidv7 generates version 7 uuids', () => {
		expect(uuidv7()).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
	});
});

describe('derived Zod', () => {
	const id = uuidv7();
	test('select requires every column', () => {
		expect(
			selectSchema(organizations).safeParse({ id, name: 'A', legalName: null })
				.success,
		).toBe(true);
		expect(
			selectSchema(organizations).safeParse({ id, name: 'A' }).success,
		).toBe(false);
	});

	test('insert requires not null columns without a default only', () => {
		const schema = insertSchema(orders);
		const ok = schema.safeParse({ organizationId: id, number: 'N1' });
		expect(ok.success).toBe(true);
		expect(schema.safeParse({ organizationId: id }).success).toBe(false);
		expect(
			schema.safeParse({ organizationId: id, number: 'N1', status: 'nope' })
				.success,
		).toBe(false);
		expect(
			schema.safeParse({ organizationId: id, number: 'N1', total: 'abc' })
				.success,
		).toBe(false);
		expect(
			schema.safeParse({
				organizationId: id,
				number: 'N1',
				total: '12.50',
				views: 3n,
			}).success,
		).toBe(true);
	});

	test('update is partial and refuses nothing it omits', () => {
		const schema = updateSchema(orders);
		expect(schema.safeParse({}).success).toBe(true);
		expect(schema.safeParse({ number: 'N2', deletedAt: null }).success).toBe(
			true,
		);
		expect(schema.safeParse({ number: 5 }).success).toBe(false);
		expect(schema.parse({ id, number: 'N2' })).toEqual({ number: 'N2' });
	});

	test('jsonb validates through its schema', () => {
		const schema = insertSchema(orders);
		const base = { organizationId: id, number: 'N1' };
		expect(
			schema.safeParse({ ...base, meta: { source: 'web', coupons: [] } })
				.success,
		).toBe(true);
		expect(schema.safeParse({ ...base, meta: { source: 1 } }).success).toBe(
			false,
		);
	});
});
