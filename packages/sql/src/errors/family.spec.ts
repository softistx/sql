import { describe, expect, expectTypeOf, test } from 'bun:test';
import * as fixtures from '../query/fixtures';
import { orders } from '../query/fixtures';
import { recorder } from '../query/recorder';
import {
	InvalidCursorError,
	isSqlError,
	MigrationError,
	RowValidationError,
	ScopeError,
	SqlError,
	TenantNotSetError,
	UsageError,
	VersionConflictError,
} from './index';

const issue = { code: 'custom', path: ['a'], message: 'bad' } as never;

describe('one error family', () => {
	const samples = [
		[new UsageError('x'), 'invalid-usage'],
		[new UsageError('x', 'tenant-mismatch'), 'tenant-mismatch'],
		[new ScopeError('x'), 'scope-required'],
		[new InvalidCursorError(), 'invalid-cursor'],
		[new RowValidationError(0, [issue]), 'row-validation'],
		[new MigrationError('checksum-mismatch', 'x'), 'checksum-mismatch'],
		[new MigrationError('missing-file', 'x'), 'missing-file'],
		[new MigrationError('out-of-order', 'x'), 'out-of-order'],
		[new MigrationError('duplicate-id', 'x'), 'duplicate-id'],
		[new MigrationError('migration-failed', 'x'), 'migration-failed'],
		[new VersionConflictError('t', 1, 1, 2), 'version-conflict'],
		[new TenantNotSetError('x', {}), 'tenant-not-set'],
	] as const;

	test.each(samples)(
		'%p carries its code and extends SqlError',
		(error, code) => {
			expect(error).toBeInstanceOf(SqlError);
			expect(error.code).toBe(code);
			expect(error.name).toBe(error.constructor.name);
			expect(isSqlError(error)).toBe(true);
			expect(isSqlError(error, code)).toBe(true);
			expect(isSqlError(error, 'unique-violation')).toBe(false);
		},
	);

	test('isSqlError narrows to the class of its code', () => {
		const error: unknown = new VersionConflictError('t', 'id', 1, 2);
		if (isSqlError(error, 'version-conflict')) {
			expectTypeOf(error).toEqualTypeOf<VersionConflictError>();
			expect(error.expectedVersion).toBe(1);
			expect(error.actualVersion).toBe(2);
		} else {
			throw new Error('expected a version conflict');
		}
		const other: unknown = new RowValidationError(3, [issue]);
		if (isSqlError(other, 'row-validation')) {
			expectTypeOf(other).toEqualTypeOf<RowValidationError>();
			expect(other.index).toBe(3);
		}
		const migration: unknown = new MigrationError('out-of-order', 'x');
		if (isSqlError(migration, 'out-of-order'))
			expectTypeOf(migration).toEqualTypeOf<MigrationError>();
		const any: unknown = new UsageError('x');
		if (isSqlError(any)) expectTypeOf(any).toEqualTypeOf<SqlError>();
	});
});

describe('UsageError on misuse', () => {
	const { db } = recorder(fixtures);

	test('update and delete without where name everyRow()', () => {
		for (const build of [
			() => db.update(orders).set({ status: 'void' }).toSQL(),
			() => db.delete(orders).toSQL(),
		]) {
			try {
				build();
				throw new Error('expected a UsageError');
			} catch (error) {
				expect(isSqlError(error, 'invalid-usage')).toBe(true);
				expect((error as Error).message).toContain('everyRow()');
			}
		}
	});

	test('an empty set and an unknown column are usage errors', () => {
		expect(() => db.update(orders).set({}).everyRow().toSQL()).toThrow(
			UsageError,
		);
		expect(() =>
			db
				.update(orders)
				.set({ nope: 1 } as never)
				.everyRow()
				.toSQL(),
		).toThrow(UsageError);
	});
});
