import { describe, expectTypeOf, test } from 'bun:test';
import type { z } from 'zod';
import { orders, type organizations } from './fixtures';
import type { Insert, Row, Update } from './index';
import {
	insertSchema,
	selectSchema,
	table,
	updateSchema,
	uuidPrimaryKey,
} from './index';

type HasAny<T, D extends readonly 1[] = []> = 0 extends 1 & T
	? true
	: D['length'] extends 5
		? false
		: T extends Date | bigint
			? false
			: T extends readonly (infer U)[]
				? HasAny<U, [...D, 1]>
				: T extends object
					? true extends { [K in keyof T]: HasAny<T[K], [...D, 1]> }[keyof T]
						? true
						: false
					: false;

describe('inferred types (checked by bun check)', () => {
	test('Row', () => {
		type R = Row<typeof orders>;
		expectTypeOf<R['status']>().toEqualTypeOf<'open' | 'paid' | 'void'>();
		expectTypeOf<R['total']>().toEqualTypeOf<string>();
		expectTypeOf<R['views']>().toEqualTypeOf<bigint | null>();
		expectTypeOf<R['createdAt']>().toEqualTypeOf<Date>();
		expectTypeOf<R['deletedAt']>().toEqualTypeOf<Date | null>();
		expectTypeOf<R['meta']>().toEqualTypeOf<{
			source: string;
			coupons: string[];
		} | null>();
		expectTypeOf<HasAny<R>>().toEqualTypeOf<false>();
	});

	test('Insert requires exactly the not null columns without default', () => {
		type I = Insert<typeof orders>;
		type Required = keyof {
			[K in keyof I as Record<never, never> extends Pick<I, K> ? never : K]: 1;
		};
		expectTypeOf<Required>().toEqualTypeOf<'organizationId' | 'number'>();
		expectTypeOf<I['status']>().toEqualTypeOf<
			'open' | 'paid' | 'void' | undefined
		>();
		expectTypeOf<I['views']>().toEqualTypeOf<bigint | null | undefined>();
		expectTypeOf<HasAny<I>>().toEqualTypeOf<false>();
	});

	test('Update is partial and excludes the primary key', () => {
		type U = Update<typeof orders>;
		expectTypeOf<keyof U>().not.toMatchTypeOf<'id'>();
		expectTypeOf<'id' extends keyof U ? true : false>().toEqualTypeOf<false>();
		expectTypeOf<U['number']>().toEqualTypeOf<string | undefined>();
		expectTypeOf<Record<never, never>>().toMatchTypeOf<U>();
		expectTypeOf<HasAny<U>>().toEqualTypeOf<false>();
		expectTypeOf<Update<typeof organizations>>().toEqualTypeOf<{
			name?: string | undefined;
			legalName?: string | null | undefined;
		}>();
	});

	test('derived Zod schemas match the inferred types', () => {
		const s = selectSchema(orders);
		const i = insertSchema(orders);
		const u = updateSchema(orders);
		expectTypeOf<z.output<typeof s>>().toEqualTypeOf<Row<typeof orders>>();
		expectTypeOf<z.output<typeof i>>().toEqualTypeOf<Insert<typeof orders>>();
		expectTypeOf<z.output<typeof u>>().toEqualTypeOf<Update<typeof orders>>();
	});

	test('column completion offers columns only', () => {
		type Keys = Exclude<keyof typeof orders, symbol>;
		expectTypeOf<Keys>().toEqualTypeOf<
			| 'id'
			| 'organizationId'
			| 'number'
			| 'status'
			| 'total'
			| 'quantity'
			| 'views'
			| 'paid'
			| 'meta'
			| 'createdAt'
			| 'deletedAt'
		>();
	});

	test('wrong values and columns are refused', () => {
		// @ts-expect-error a column that does not exist
		orders.totl;
		// @ts-expect-error a missing required key
		const missing: Insert<typeof orders> = { organizationId: 'x' };
		const wrong: Insert<typeof orders> = {
			organizationId: 'x',
			number: 'n',
			// @ts-expect-error a wrong value type
			quantity: 'many',
		};
		void missing;
		void wrong;
	});
});

describe('option columns', () => {
	test('timestamps adds the two dates, actors adds the people too', () => {
		const stamped = table({ id: uuidPrimaryKey() }, { timestamps: true });
		type S = Row<typeof stamped>;
		expectTypeOf<S['createdAt']>().toEqualTypeOf<Date>();
		expectTypeOf<S['updatedAt']>().toEqualTypeOf<Date>();
		expectTypeOf<keyof S>().toEqualTypeOf<'id' | 'createdAt' | 'updatedAt'>();
		const acted = table({ id: uuidPrimaryKey() }, { actors: true });
		type A = Row<typeof acted>;
		expectTypeOf<A['createdBy']>().toEqualTypeOf<string | null>();
		expectTypeOf<keyof A>().toEqualTypeOf<
			'id' | 'createdAt' | 'updatedAt' | 'createdBy' | 'updatedBy'
		>();
		const plain = table({ id: uuidPrimaryKey() });
		expectTypeOf<keyof Row<typeof plain>>().toEqualTypeOf<'id'>();
	});
});
