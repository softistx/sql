import { z } from 'zod';
import {
	bigint,
	boolean,
	enumeration,
	index,
	integer,
	jsonb,
	now,
	numeric,
	sqlExpr,
	table,
	text,
	timestamptz,
	unique,
	uuid,
	uuidPrimaryKey,
} from './index';

export const organizations = table('organizations', {
	id: uuidPrimaryKey(),
	name: text().notNull(),
	legalName: text(),
});

export const orders = table(
	'orderHeaders',
	{
		id: uuidPrimaryKey(),
		organizationId: uuid()
			.references(() => organizations.id, { onDelete: 'cascade' })
			.notNull(),
		number: text().notNull(),
		status: enumeration(['open', 'paid', 'void'] as const)
			.notNull()
			.default('open'),
		total: numeric().notNull().default('0'),
		quantity: integer().notNull().default(0),
		views: bigint(),
		paid: boolean().notNull().default(false),
		meta: jsonb(z.object({ source: z.string(), coupons: z.array(z.string()) })),
		createdAt: timestamptz().notNull().default(now()),
		deletedAt: timestamptz().name('removed_at'),
	},
	{
		indexes: (c) => [
			unique(c.organizationId, c.number),
			index(c.createdAt).filter(sqlExpr('deleted_at is null')),
		],
	},
);
