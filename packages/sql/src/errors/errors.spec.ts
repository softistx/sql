import { describe, expect, test } from 'bun:test';
import {
	type DatabaseError,
	DeadlockError,
	ForeignKeyViolationError,
	isRetryable,
	isSqlError,
	mapError,
	SerializationFailureError,
	UniqueViolationError,
} from './index';
import { keyColumns } from './map';

const driver = (errno: string, extra: Record<string, unknown> = {}) =>
	Object.assign(new Error('boom'), { errno, ...extra });

describe('mapError (no database)', () => {
	test('maps SQLSTATE to typed errors with stable codes', () => {
		expect(mapError(driver('23505'))).toBeInstanceOf(UniqueViolationError);
		expect(mapError(driver('23503'))).toBeInstanceOf(ForeignKeyViolationError);
		expect((mapError(driver('23502')) as DatabaseError).code).toBe(
			'not-null-violation',
		);
		expect((mapError(driver('23514')) as DatabaseError).code).toBe(
			'check-violation',
		);
		expect(mapError(driver('40001'))).toBeInstanceOf(SerializationFailureError);
		expect(mapError(driver('40P01'))).toBeInstanceOf(DeadlockError);
		expect((mapError(driver('42P01')) as DatabaseError).code).toBe(
			'database-error',
		);
	});

	test('keeps the cause and the details', () => {
		const raw = driver('23505', {
			constraint: 'u',
			table: 't',
			detail: 'Key (a, b)=(1, 2) already exists.',
		});
		const mapped = mapError(raw) as UniqueViolationError;
		expect(mapped.cause).toBe(raw);
		expect(mapped.constraint).toBe('u');
		expect(mapped.columns).toEqual(['a', 'b']);
		expect(mapped.sqlState).toBe('23505');
	});

	test('leaves other errors alone and is idempotent', () => {
		const plain = new Error('x');
		expect(mapError(plain)).toBe(plain);
		const mapped = mapError(driver('23505'));
		expect(mapError(mapped)).toBe(mapped);
	});

	test('guards', () => {
		const unique = mapError(driver('23505'));
		expect(isSqlError(unique)).toBe(true);
		expect(isSqlError(unique, 'unique-violation')).toBe(true);
		expect(isSqlError(unique, 'check-violation')).toBe(false);
		expect(isSqlError(new Error('x'))).toBe(false);
		expect(isRetryable(mapError(driver('40001')))).toBe(true);
		expect(isRetryable(unique)).toBe(false);
	});

	test('keyColumns parses quoted names', () => {
		expect(keyColumns('Key ("Org Id", name)=(1, x) already exists.')).toEqual([
			'Org Id',
			'name',
		]);
		expect(keyColumns(undefined)).toBeUndefined();
	});
});
