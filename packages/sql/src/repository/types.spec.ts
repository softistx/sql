import { describe, expectTypeOf, test } from 'bun:test';
import type { Row } from '../schema';
import type { notes, projects } from './fixtures';
import type { RepoInsert, RepoUpdate } from './types';

describe('repository types (checked by bun check)', () => {
	test('option columns join the row', () => {
		type R = Row<typeof projects>;
		expectTypeOf<R['version']>().toEqualTypeOf<number>();
		expectTypeOf<R['deletedAt']>().toEqualTypeOf<Date | null>();
		expectTypeOf<R['createdBy']>().toEqualTypeOf<string | null>();
		expectTypeOf<R['name']>().toEqualTypeOf<string>();
	});

	test('the tenant column is optional on insert, the name is required', () => {
		type I = RepoInsert<typeof projects>;
		expectTypeOf<{ name: string }>().toMatchTypeOf<I>();
		expectTypeOf<{ organisationId: string; name: string }>().toMatchTypeOf<I>();
		expectTypeOf<{ rank: number }>().not.toMatchTypeOf<I>();
	});

	test('a table without options has no option columns', () => {
		type R = Row<typeof notes>;
		expectTypeOf<keyof R>().toEqualTypeOf<'id' | 'body'>();
	});

	test('the update patch is Update<T> without id and managed columns', () => {
		type P = RepoUpdate<typeof projects>;
		expectTypeOf<{ name: string }>().toMatchTypeOf<P>();
		expectTypeOf<{ rank: number }>().toMatchTypeOf<P>();
		expectTypeOf<{ organisationId: string }>().not.toMatchTypeOf<P>();
		expectTypeOf<{ version: number }>().not.toMatchTypeOf<P>();
		expectTypeOf<{ id: string }>().not.toMatchTypeOf<P>();
		expectTypeOf<{ createdBy: string }>().not.toMatchTypeOf<P>();
	});
});
