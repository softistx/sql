import type { Db } from '../connection';
import { quote } from '../query/context';
import type { SchemaShape } from '../query/identity';
import { outbox } from './table';

/** Sent rows are kept 7 days by default. */
export const DEFAULT_PURGE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** The purge runs at most once an hour by default. */
export const DEFAULT_PURGE_INTERVAL_MS = 60 * 60 * 1000;
/** Rows deleted per statement by default. */
export const DEFAULT_PURGE_BATCH_SIZE = 1000;

export interface PurgeOptions {
	readonly db: Db<SchemaShape>;
	readonly olderThanMs: number;
	readonly batchSize: number;
	/** Checked between batches: return false to stop early. */
	readonly proceed?: (() => boolean) | undefined;
}

/**
 * Deletes sent rows older than the cutoff, `batchSize` per statement so one
 * huge delete never holds the table. Returns the rows deleted.
 */
export async function purgeSent(options: PurgeOptions): Promise<number> {
	const { db, olderThanMs, batchSize } = options;
	const table = quote(db.names.nameOf(outbox));
	let total = 0;
	do {
		const deleted = await db.query<{ id: string }>(
			`delete from ${table} where id in (
				select id from ${table}
				where sent_at is not null and sent_at < now() - ($1::bigint * interval '1 millisecond')
				order by sent_at
				limit $2
				for update skip locked
			) returning id`,
			[olderThanMs, batchSize],
		);
		total += deleted.length;
		if (deleted.length < batchSize) break;
	} while (options.proceed?.() ?? true);
	return total;
}
