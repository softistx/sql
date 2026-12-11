import { describe, expectTypeOf, test } from 'bun:test';
import type { Row } from '../schema';
import { relational } from './find';
import {
	type customers,
	lines,
	orders,
	type products,
	registry,
} from './fixtures';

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

const r = relational({ query: async () => [] }, registry);

describe('relations types (checked by bun check)', () => {
	test('exact nested result: arrays for many, | null for a nullable FK', () => {
		const q = r.query(orders, {
			with: {
				customer: true,
				lines: { with: { product: { with: { parent: true, tags: true } } } },
			},
		});
		type F = typeof q.resultType;
		expectTypeOf<F['customer']>().toEqualTypeOf<Row<typeof customers> | null>();
		expectTypeOf<
			F['lines'][number]['product']['name']
		>().toEqualTypeOf<string>();
		expectTypeOf<
			F['lines'][number]['product']['stock']
		>().toEqualTypeOf<bigint>();
		expectTypeOf<F['lines'][number]['product']['parent']>().toEqualTypeOf<
			Row<typeof products> | null extends infer X ? X : never
		>();
		expectTypeOf<
			F['lines'][number]['product']['tags'][number]['label']
		>().toEqualTypeOf<string>();
		expectTypeOf<HasAny<F>>().toEqualTypeOf<false>();
	});

	test('unrequested relations are absent; no with is the plain row', () => {
		const plain = r.query(orders);
		expectTypeOf(plain.resultType).toEqualTypeOf<Row<typeof orders>>();
		const q = r.query(orders, { with: { customer: true } });
		expectTypeOf<
			'lines' extends keyof typeof q.resultType ? true : false
		>().toEqualTypeOf<false>();
		const q2 = r.query(lines, { with: { order: true } });
		expectTypeOf<
			'product' extends keyof typeof q2.resultType ? true : false
		>().toEqualTypeOf<false>();
	});

	test('unknown relation names are rejected at every depth', () => {
		// @ts-expect-error not a relation of orders
		r.query(orders, { with: { nope: true } });
		// @ts-expect-error not a relation of lines
		r.query(orders, { with: { lines: { with: { nope: true } } } });
		r.query(orders, {
			// @ts-expect-error not a relation of products, three levels down
			with: { lines: { with: { product: { with: { nope: true } } } } },
		});
		// @ts-expect-error orderBy takes columns of the target
		r.query(orders, { with: { lines: { orderBy: { nope: 'asc' } } } });
	});

	test('where callbacks see the target table; relation options are typed', () => {
		r.query(orders, {
			with: { lines: { where: (l) => eqQty(l.quantity), limit: 2 } },
		});
		// @ts-expect-error a to-one relation takes no limit
		r.query(orders, { with: { customer: { limit: 1 } } });
	});
});

declare function eqQty(c: {
	phantom: { type: number };
}): import('../query/expr').Expr;
