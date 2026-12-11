import { customers, orderLines, orders } from '../query/fixtures';
import {
	bigint,
	integer,
	numeric,
	table,
	text,
	timestamptz,
	uuid,
	uuidPrimaryKey,
} from '../schema';
import { defineRelations, relations } from './define';

export { customers, orderLines, orders };

export const products = table('products', {
	id: uuidPrimaryKey(),
	name: text().notNull(),
	stock: bigint().notNull().default(0n),
	price: numeric().notNull().default('0'),
	parentId: uuid(),
	restockedAt: timestamptz(),
});

export const tags = table('tags', {
	id: uuidPrimaryKey(),
	label: text().notNull(),
});

export const productTags = table('productTags', {
	productId: uuid()
		.references(() => products.id)
		.notNull(),
	tagId: uuid()
		.references(() => tags.id)
		.notNull(),
	rank: integer(),
});

export const lines = table('lineItems', {
	id: uuidPrimaryKey(),
	orderId: uuid()
		.references(() => orders.id)
		.notNull(),
	productId: uuid()
		.references(() => products.id)
		.notNull(),
	quantity: integer().notNull(),
});

export const orderRelations = relations(orders, ({ one, many }) => ({
	customer: one(customers, { from: orders.customerId, to: customers.id }),
	lines: many(lines, { from: orders.id, to: lines.orderId }),
}));

export const lineRelations = relations(lines, ({ one }) => ({
	order: one(orders, { from: lines.orderId, to: orders.id }),
	product: one(products, { from: lines.productId, to: products.id }),
}));

export const productRelations = relations(products, ({ one, many }) => ({
	parent: one(products, { from: products.parentId, to: products.id }),
	lines: many(lines, { from: products.id, to: lines.productId }),
	tags: many(tags, {
		from: products.id,
		to: tags.id,
		through: { from: productTags.productId, to: productTags.tagId },
	}),
}));

export const customerRelations = relations(customers, ({ many }) => ({
	orders: many(orders, { from: customers.id, to: orders.customerId }),
}));

export const registry = defineRelations(
	orderRelations,
	lineRelations,
	productRelations,
	customerRelations,
);
