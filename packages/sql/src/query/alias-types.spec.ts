import { describe, expectTypeOf, test } from 'bun:test';
import { eq, relations } from '../index';
import { type AnyTable, alias, type Row } from '../schema';
import * as fixtures from './fixtures';
import { customers, orderLines, orders } from './fixtures';
import { recorder } from './recorder';

const { db } = recorder(fixtures);
const buyer = alias(customers, 'buyer');
const payer = alias(customers, 'payer');

describe('alias types (checked by bun check)', () => {
	test('a left join makes the aliased side nullable, and only that side', () => {
		const q = db
			.select({ mine: customers.name, theirs: payer.name, b: buyer.id })
			.from(customers)
			.innerJoin(buyer, eq(buyer.id, customers.id))
			.leftJoin(payer, eq(payer.id, customers.id));
		expectTypeOf(q.resultType).toEqualTypeOf<{
			mine: string;
			theirs: string | null;
			b: string;
		}>();

		const reversed = db
			.select({ mine: customers.name, theirs: buyer.name })
			.from(buyer)
			.leftJoin(customers, eq(customers.id, buyer.id));
		expectTypeOf(reversed.resultType).toEqualTypeOf<{
			mine: string | null;
			theirs: string;
		}>();
	});

	test('whole rows are keyed by the alias name', () => {
		const q = db
			.select()
			.from(customers)
			.innerJoin(buyer, eq(buyer.id, customers.id))
			.leftJoin(payer, eq(payer.id, customers.id));
		type Q = typeof q.resultType;
		expectTypeOf<keyof Q>().toEqualTypeOf<'customers' | 'buyer' | 'payer'>();
		expectTypeOf<Q['customers']>().toEqualTypeOf<Row<typeof customers>>();
		expectTypeOf<Q['buyer']>().toEqualTypeOf<Row<typeof customers>>();
		expectTypeOf<Q['payer']>().toEqualTypeOf<Row<typeof customers> | null>();

		const one = db.select().from(buyer);
		expectTypeOf(one.resultType).toEqualTypeOf<Row<typeof customers>>();
	});

	test('columns keep their types', () => {
		const other = alias(orders, 'other');
		db.select({ id: other.id })
			.from(other)
			.where(eq(other.status, 'paid'))
			.innerJoin(orderLines, eq(orderLines.orderId, other.id));
		// @ts-expect-error not a member of the enum
		eq(other.status, 'lost');
		// @ts-expect-error a number is not a string column
		eq(other.number, 1);
		// @ts-expect-error not a column
		other.nope;
	});

	test('writes, find, loader, repository, relations and alias() refuse an alias', () => {
		void (() => {
			// @ts-expect-error an alias is not a write target
			db.insert(buyer);
			// @ts-expect-error an alias is not a write target
			db.update(buyer);
			// @ts-expect-error an alias is not a write target
			db.delete(buyer);
			// @ts-expect-error find takes the table itself
			db.find(buyer);
			// @ts-expect-error findFirst takes the table itself
			db.findFirst(buyer);
			// @ts-expect-error loader takes the table itself
			db.loader(buyer, buyer.id);
			// @ts-expect-error repository takes the table itself
			db.repository(buyer);
			// @ts-expect-error relations are declared on tables
			relations(buyer, () => ({}));
			// @ts-expect-error alias() does not take an alias
			alias(buyer, 'again');
		});
		// Generic code over any table still writes.
		void (<T extends AnyTable>(t: T) => db.delete(t));
	});
});
