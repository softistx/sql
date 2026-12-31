/**
 * A consumer's schema and queries, type-checked by `verify:artifacts` against
 * the packed tarball. Each assertion is exact, so a type that degrades to
 * `any` under either resolution fails. Never run.
 */
import {
	createDb,
	enumeration,
	eq,
	gt,
	type Insert,
	integer,
	jsonb,
	numeric,
	type Row,
	relations,
	table,
	text,
	timestamptz,
	type Update,
	uuid,
	uuidPrimaryKey,
} from '@softistx/sql';
import { z } from 'zod';

type Equal<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
		? true
		: false;
type Expect<T extends true> = T;
type Expand<T> = T extends Date
	? T
	: T extends object
		? { [K in keyof T]: Expand<T[K]> }
		: T;

export const customers = table(
	{
		id: uuidPrimaryKey(),
		organisationId: uuid().notNull(),
		name: text().notNull(),
		profile: jsonb(z.object({ plan: z.enum(['free', 'pro']) })).notNull(),
		visits: integer().notNull().default(0),
		seenAt: timestamptz(),
	},
	{ tenant: 'organisationId', softDelete: true, actors: true, version: true },
);

export const orders = table({
	id: uuidPrimaryKey(),
	customerId: uuid()
		.references(() => customers.id)
		.notNull(),
	status: enumeration(['draft', 'paid'] as const)
		.notNull()
		.default('draft'),
	total: numeric().notNull().default('0'),
});

export const orderRelations = relations(orders, ({ one }) => ({
	customer: one(customers, { from: orders.customerId, to: customers.id }),
}));

const db = createDb({
	url: '',
	schema: { customers, orders, orderRelations },
});

export async function queries(): Promise<void> {
	const selected = await db
		.select({ id: orders.id, total: orders.total, status: orders.status })
		.from(orders)
		.where(gt(orders.total, '100'));
	const found = await db.find(orders, { with: { customer: true } });
	const joined = await db
		.select({ name: customers.name, order: orders.id })
		.from(customers)
		.leftJoin(orders, eq(orders.customerId, customers.id));
	const repository = db.repository(customers).scoped('tenant', 'actor');
	const inserted = await repository.insert({
		name: 'Ada',
		profile: { plan: 'pro' },
	});

	type Selected = Expect<
		Equal<
			Expand<typeof selected>,
			{ id: string; total: string; status: 'draft' | 'paid' }[]
		>
	>;
	type Found = Expect<
		Equal<
			Expand<
				NonNullable<NonNullable<(typeof found)[number]>['customer']>['profile']
			>,
			{ plan: 'free' | 'pro' }
		>
	>;
	type Joined = Expect<
		Equal<
			Expand<typeof joined>,
			{ name: string; order: string | null }[]
		>
	>;
	type Inserted = Expect<
		Equal<typeof inserted.seenAt, Date | null>
	>;
	type Read = Expect<Equal<Row<typeof orders>['status'], 'draft' | 'paid'>>;
	type Written = Expect<
		Equal<Insert<typeof orders>['customerId'], string>
	>;
	type Changed = Expect<
		Equal<Update<typeof orders>['total'] extends string | undefined ? 1 : 0, 1>
	>;

	const checked: [Selected, Found, Joined, Inserted, Read, Written, Changed] = [
		true,
		true,
		true,
		true,
		true,
		true,
		true,
	];
	void checked;
}

// An unknown column is refused: a schema typed `any` would accept it.
export const refused = () =>
	// @ts-expect-error `nope` is not a column
	db.select({ id: orders.nope }).from(orders);
