import {
	index,
	integer,
	jsonb,
	now,
	sqlExpr,
	table,
	text,
	timestamptz,
	uuidPrimaryKey,
} from '../schema';

/**
 * The outbox table. Put it in the schema (or `createTestDatabases({ schema })`)
 * so migrations create it. A row is written in the same transaction as the
 * change it announces; the relay forwards it afterwards.
 */
export const outbox = table(
	'outbox',
	{
		id: uuidPrimaryKey(),
		topic: text().notNull(),
		/** Optional business key, forwarded with the message. */
		key: text(),
		payload: jsonb().notNull(),
		attempts: integer().notNull().default(0),
		createdAt: timestamptz().notNull().default(now()),
		/** The row is claimable from this instant: pushed forward by each retry. */
		availableAt: timestamptz().notNull().default(now()),
		sentAt: timestamptz(),
		/** Set when `maxAttempts` is spent: the row is parked, never claimed again. */
		failedAt: timestamptz(),
		lastError: text(),
	},
	{
		indexes: (c) => [
			index(c.availableAt).filter(
				sqlExpr('sent_at is null and failed_at is null'),
			),
		],
	},
);

/** The default NOTIFY channel. */
export const DEFAULT_CHANNEL = 'softistx_outbox';
