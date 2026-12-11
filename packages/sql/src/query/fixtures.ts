import { z } from 'zod';
import {
	enumeration,
	integer,
	jsonb,
	now,
	numeric,
	table,
	text,
	timestamptz,
	uuid,
	uuidPrimaryKey,
} from '../schema';

export const customers = table('customers', {
	id: uuidPrimaryKey(),
	name: text().notNull(),
	email: text(),
});

export const orders = table('orderHeaders', {
	id: uuidPrimaryKey(),
	customerId: uuid().references(() => customers.id),
	number: text().notNull(),
	status: enumeration(['open', 'paid', 'void'] as const)
		.notNull()
		.default('open'),
	total: numeric().notNull().default('0'),
	quantity: integer().notNull().default(0),
	meta: jsonb(z.object({ source: z.string() })),
	createdAt: timestamptz().notNull().default(now()),
	deletedAt: timestamptz().name('removed_at'),
});

export const orderLines = table('orderLines', {
	id: uuidPrimaryKey(),
	orderId: uuid()
		.references(() => orders.id)
		.notNull(),
	label: text().notNull(),
	amount: numeric().notNull(),
});
