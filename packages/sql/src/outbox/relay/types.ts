import type { Db } from '../../connection';
import type { SchemaShape } from '../../query/identity';

/** One claimed row, as the port receives it. */
export interface OutboxRecord {
	/** The outbox row id: use it as the idempotency key downstream. */
	readonly id: string;
	readonly topic: string;
	readonly key: string | null;
	readonly payload: unknown;
	/** Failed attempts before this one. */
	readonly attempts: number;
}

/** Where messages go. Throw to have the relay retry with backoff. */
export interface OutboxPort {
	send(record: OutboxRecord): Promise<void>;
}

/** Subscribes to a NOTIFY channel; resolves with its unsubscribe function. */
export type Listener = (
	channel: string,
	onNotify: () => void,
) => Promise<() => Promise<void>>;

export interface OutboxRelayOptions {
	readonly db: Db<SchemaShape>;
	readonly port: OutboxPort;
	/** Wakes the relay on NOTIFY, e.g. `pgListener(url)`. Without it the relay only polls. */
	readonly listener?: Listener;
	/** Default `softistx_outbox`. */
	readonly channel?: string;
	/** Fallback poll, also what picks up retries that became due. Default 5000 ms. */
	readonly pollIntervalMs?: number;
	/** Rows claimed per transaction. Default 50. */
	readonly batchSize?: number;
	/** Sends before a row is parked in `failed_at`. Default 10. */
	readonly maxAttempts?: number;
	/** Retry delay: `min(maxMs, baseMs * 2^(attempts-1))`. Defaults 500 ms and 60 s. */
	readonly backoff?: { readonly baseMs?: number; readonly maxMs?: number };
	/**
	 * Sent rows older than this many ms are deleted. Default 7 days; `false`
	 * keeps them. Failed rows (`failed_at`) are never purged.
	 */
	readonly purgeAfterMs?: number | false;
	/** At most one purge per interval, on the relay's loop. Default 1 hour. */
	readonly purgeIntervalMs?: number;
	/** Rows deleted per statement. Default 1000. */
	readonly purgeBatchSize?: number;
	/** Receives a failed send or a failed cycle. */
	readonly onError?: (error: unknown, record?: OutboxRecord) => void;
}

export interface OutboxRelay {
	/** Starts listening and polling. Idempotent. */
	start(): Promise<void>;
	/** Claims and forwards what is due, until nothing is left. Returns the rows sent. */
	flush(): Promise<number>;
	/** Deletes the sent rows past `purgeAfterMs` now, in batches. Returns the rows deleted (0 when disabled). */
	purge(): Promise<number>;
	/** Stops waking, waits for the cycle in progress, unsubscribes. */
	stop(): Promise<void>;
}
