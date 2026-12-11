import type { Executor } from '../connection';
import { DEFAULT_CHANNEL } from './table';

export interface OutboxMessage {
	/** Where the relay forwards it: a queue name for the Redis adapter. */
	readonly topic: string;
	/** Any JSON value. */
	readonly payload: unknown;
	/** Optional business key. */
	readonly key?: string;
}

export interface EnqueueOptions {
	/** The NOTIFY channel the relay listens on. Default `softistx_outbox`. */
	readonly channel?: string;
}

/**
 * Writes a message in the caller's transaction and sends `pg_notify`, which
 * PostgreSQL delivers only when that transaction commits (and never on a
 * rollback). Returns the row id, which is the idempotency key downstream.
 */
export async function enqueue(
	tx: Executor,
	message: OutboxMessage,
	options: EnqueueOptions = {},
): Promise<string> {
	const channel = options.channel ?? DEFAULT_CHANNEL;
	const rows = await tx.query<{ id: string }>(
		'insert into outbox (id, topic, key, payload) values ($1, $2, $3, $4::jsonb) returning id',
		[
			Bun.randomUUIDv7(),
			message.topic,
			message.key ?? null,
			JSON.stringify(message.payload ?? null),
		],
	);
	const id = rows[0]?.id as string;
	await tx.query('select pg_notify($1, $2)', [channel, id]);
	return id;
}
