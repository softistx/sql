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
 * The outbox table. Re-export it from the schema module
 * (`export { outbox } from '@softistx/sql/outbox'`): its key names it, and
 * migrations create it. A row is written in the same transaction as the
 * change it announces; the relay forwards it afterwards.
 */
export const outbox = table(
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
			// The relay's claim: `where sent_at is null and failed_at is null and
			// available_at <= now() order by created_at, id limit n`.
			index(c.createdAt, c.id).filter(
				sqlExpr('sent_at is null and failed_at is null'),
			),
			// The relay's purge of sent rows.
			index(c.sentAt).filter(sqlExpr('sent_at is not null')),
		],
	},
);

/** The default NOTIFY channel. */
export const DEFAULT_CHANNEL = 'softistx_outbox';
