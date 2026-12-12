import { describe, expectTypeOf, test } from 'bun:test';
import { recorder } from '../query/recorder';
import { type Row, table, text, uuid, uuidPrimaryKey } from '../schema';
import { relations } from './define';
import * as fixtures from './fixtures';
import { type customers, lines, orders, type products } from './fixtures';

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

const archives = table(
	{ id: uuidPrimaryKey(), name: text().notNull() },
	{ softDelete: true },
);
const notes = table({
	id: uuidPrimaryKey(),
	archiveId: uuid()
		.references(() => archives.id)
		.notNull(),
	productId: uuid()
		.references(() => fixtures.products.id)
		.notNull(),
	maybeProductId: uuid().references(() => fixtures.products.id),
});
const noteRelations = relations(notes, ({ one }) => ({
	product: one(fixtures.products, {
		from: notes.productId,
		to: fixtures.products.id,
	}),
	maybeProduct: one(fixtures.products, {
		from: notes.maybeProductId,
		to: fixtures.products.id,
	}),
	archive: one(archives, { from: notes.archiveId, to: archives.id }),
}));
const reverseRelations = relations(fixtures.products, ({ one }) => ({
	note: one(notes, { from: fixtures.products.id, to: notes.productId }),
}));

const { db } = recorder({
	...fixtures,
	notes,
	noteRelations,
	reverseRelations,
});

describe('relations types (checked by bun check)', () => {
	test('exact nested result: arrays for many, | null for a nullable FK', () => {
		const q = db.find(orders, {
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

	test('a one over a not-null FK to a table without soft delete is not null', () => {
		const q = db.find(notes, { with: { product: true } });
		expectTypeOf<(typeof q.resultType)['product']>().toEqualTypeOf<
			Row<typeof products>
		>();
	});

	test('a nullable FK stays | null', () => {
		const q = db.find(notes, { with: { maybeProduct: true } });
		expectTypeOf<(typeof q.resultType)['maybeProduct']>().toEqualTypeOf<Row<
			typeof products
		> | null>();
	});

	test('a not-null FK to a soft-delete table stays | null', () => {
		const q = db.find(notes, { with: { archive: true } });
		expectTypeOf<(typeof q.resultType)['archive']>().toEqualTypeOf<Row<
			typeof archives
		> | null>();
	});

	test('the reverse direction stays | null', () => {
		const q = db.find(fixtures.products, { with: { note: true } });
		expectTypeOf<(typeof q.resultType)['note']>().toEqualTypeOf<Row<
			typeof notes
		> | null>();
	});

	test('unrequested relations are absent; no with is the plain row', () => {
		const plain = db.find(orders);
		expectTypeOf(plain.resultType).toEqualTypeOf<Row<typeof orders>>();
		const q = db.find(orders, { with: { customer: true } });
		expectTypeOf<
			'lines' extends keyof typeof q.resultType ? true : false
		>().toEqualTypeOf<false>();
		const q2 = db.find(lines, { with: { order: true } });
		expectTypeOf<
			'product' extends keyof typeof q2.resultType ? true : false
		>().toEqualTypeOf<false>();
	});

	test('unknown relation names are rejected at every depth', () => {
		// @ts-expect-error not a relation of orders
		db.find(orders, { with: { nope: true } });
		// @ts-expect-error not a relation of lines
		db.find(orders, { with: { lines: { with: { nope: true } } } });
		db.find(orders, {
			// @ts-expect-error not a relation of products, three levels down
			with: { lines: { with: { product: { with: { nope: true } } } } },
		});
		// @ts-expect-error orderBy takes columns of the target
		db.find(orders, { with: { lines: { orderBy: { nope: 'asc' } } } });
	});

	test('where callbacks see the target table; relation options are typed', () => {
		db.find(orders, {
			with: { lines: { where: (l) => eqQty(l.quantity), limit: 2 } },
		});
		// @ts-expect-error a to-one relation takes no limit
		db.find(orders, { with: { customer: { limit: 1 } } });
	});
});

declare function eqQty(c: {
	phantom: { type: number };
}): import('../query/expr').Expr;
