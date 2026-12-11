import { describe, expectTypeOf, test } from 'bun:test';
import type { Row } from '../schema';
import type { notes, projects } from './fixtures';
import type { RepoInsert } from './types';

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
});
