import {
	boolean,
	enumeration,
	index,
	integer,
	jsonb,
	now,
	numeric,
	relations,
	searchVector,
	sqlExpr,
	table,
	text,
	timestamptz,
	unique,
	uuid,
	uuidPrimaryKey,
} from '@softistx/sql';
import { z } from 'zod';

export { outbox } from '@softistx/sql/outbox';

// ── 1. Schema ────────────────────────────────────────────────────────────

// schema.ts — each table is named after its export: organisations → "organisations",
// orderLines → "order_lines". No name is repeated, no defineSchema.

export const organisations = table({
	id: uuidPrimaryKey(),
	name: text().notNull(),
	createdAt: timestamptz().notNull().default(now()),
});

const Address = z.object({
	street: z.string(),
	city: z.string(),
	country: z.string().length(2),
});
const Profile = z.object({
	plan: z.enum(['free', 'pro']),
	address: Address,
	tags: z.array(z.string()),
});

export const customers = table(
	{
		id: uuidPrimaryKey(),
		organisationId: uuid()
			.references(() => organisations.id, { onDelete: 'cascade' })
			.notNull(),
		name: text().notNull(),
		email: text().notNull(),
		profile: jsonb(Profile).notNull(),
		active: boolean().notNull().default(true),
	},
	{
		tenant: 'organisationId',
		softDelete: true,
		actors: true,
		version: true,
		indexes: (c) => [
			unique(c.organisationId, c.email),
			index(c.profile).using('gin'),
		],
	},
);

export const products = table(
	{
		id: uuidPrimaryKey(),
		organisationId: uuid().notNull(),
		sku: text().notNull(),
		name: text().notNull(),
		description: text().notNull().default(''),
		price: numeric().notNull().default('0'),
		stock: integer().notNull().default(0),
		search: searchVector({
			from: [{ column: 'name', weight: 'A' }, 'description'],
			language: 'french',
			unaccent: true,
		}),
	},
	{
		tenant: 'organisationId',
		softDelete: true,
		version: true,
		indexes: (c) => [unique(c.organisationId, c.sku)],
	},
);

export const orders = table(
	{
		id: uuidPrimaryKey(),
		organisationId: uuid().notNull(),
		customerId: uuid()
			.references(() => customers.id)
			.notNull(),
		number: text().notNull(),
		status: enumeration(['draft', 'confirmed', 'paid', 'cancelled'] as const)
			.notNull()
			.default('draft'),
		total: numeric().notNull().default('0'),
		placedAt: timestamptz(),
	},
	{
		tenant: 'organisationId',
		softDelete: true,
		actors: true,
		version: true,
		indexes: (c) => [
			unique(c.organisationId, c.number),
			index(c.placedAt).filter(sqlExpr("status <> 'draft'")),
		],
	},
);

export const orderLines = table(
	{
		id: uuidPrimaryKey(),
		organisationId: uuid().notNull(),
		orderId: uuid()
			.references(() => orders.id, { onDelete: 'cascade' })
			.notNull(),
		productId: uuid()
			.references(() => products.id)
			.notNull(),
		quantity: integer().notNull(),
		unitPrice: numeric().notNull(),
	},
	{ tenant: 'organisationId' },
);

// Relations live in the same module; createDb picks them up.
export const orderRelations = relations(orders, ({ one, many }) => ({
	customer: one(customers, { from: orders.customerId, to: customers.id }),
	lines: many(orderLines, { from: orders.id, to: orderLines.orderId }),
}));
export const lineRelations = relations(orderLines, ({ one }) => ({
	product: one(products, { from: orderLines.productId, to: products.id }),
}));

// A table that keeps a name of its own: table({ ... }, { name: 'legacy_users' }).
