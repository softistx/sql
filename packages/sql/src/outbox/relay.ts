import { SQL } from 'bun';
import type { Db } from '../connection';
import { quote } from '../query/context';
import type { SchemaShape } from '../query/identity';
import {
	DEFAULT_PURGE_AFTER_MS,
	DEFAULT_PURGE_BATCH_SIZE,
	DEFAULT_PURGE_INTERVAL_MS,
	purgeSent,
} from './purge';
import { DEFAULT_CHANNEL, outbox } from './table';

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

/** A LISTEN on its own connection (Bun.SQL), closed by the returned function. */
export function pgListener(url: string): Listener {
	return async (channel, onNotify) => {
		const sql = new SQL({ url, max: 1, adapter: 'postgres' });
		await sql.listen(channel, () => onNotify());
		return () => sql.close();
	};
}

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

interface Row {
	id: string;
	topic: string;
	key: string | null;
	payload: unknown;
	attempts: number;
}

export function createOutboxRelay(options: OutboxRelayOptions): OutboxRelay {
	const { db, port } = options;
	const channel = options.channel ?? DEFAULT_CHANNEL;
	const pollMs = options.pollIntervalMs ?? 5000;
	const batchSize = options.batchSize ?? 50;
	const maxAttempts = options.maxAttempts ?? 10;
	const baseMs = options.backoff?.baseMs ?? 500;
	const maxMs = options.backoff?.maxMs ?? 60_000;

	const purgeAfterMs = options.purgeAfterMs ?? DEFAULT_PURGE_AFTER_MS;
	const purgeIntervalMs = options.purgeIntervalMs ?? DEFAULT_PURGE_INTERVAL_MS;
	const purgeBatchSize = options.purgeBatchSize ?? DEFAULT_PURGE_BATCH_SIZE;
	let lastPurge = 0;

	let running = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let unlisten: (() => Promise<void>) | undefined;
	let current: Promise<unknown> = Promise.resolve();
	let pending = false;
	let starting: Promise<void> | undefined;
	/** Bumped by `stop()`: a `start()` still subscribing sees it changed and unsubscribes. */
	let epoch = 0;

	const report = (error: unknown, record?: OutboxRecord) => {
		try {
			options.onError?.(error, record);
		} catch {
			// A throwing hook must not stop the relay.
		}
	};

	/** One transaction: claim a batch, forward each row, mark it. Returns rows sent. */
	const cycle = async (): Promise<{ claimed: number; sent: number }> =>
		db.transaction(async (tx) => {
			const table = quote(tx.names.nameOf(outbox));
			const rows = await tx.query<Row>(
				`select id, topic, key, payload, attempts from ${table}
				 where sent_at is null and failed_at is null and available_at <= now()
				 order by created_at, id
				 limit $1
				 for update skip locked`,
				[batchSize],
			);
			let sent = 0;
			for (const row of rows) {
				const record: OutboxRecord = {
					id: row.id,
					topic: row.topic,
					key: row.key,
					payload: row.payload,
					attempts: row.attempts,
				};
				try {
					await port.send(record);
					await tx.query(`update ${table} set sent_at = now() where id = $1`, [
						row.id,
					]);
					sent++;
				} catch (error) {
					report(error, record);
					const attempts = row.attempts + 1;
					const message =
						error instanceof Error ? error.message : String(error);
					if (attempts >= maxAttempts) {
						await tx.query(
							`update ${table} set attempts = $2, failed_at = now(), last_error = $3 where id = $1`,
							[row.id, attempts, message],
						);
					} else {
						const delay = Math.min(maxMs, baseMs * 2 ** (attempts - 1));
						await tx.query(
							`update ${table} set attempts = $2, last_error = $3,
							 available_at = now() + ($4::int * interval '1 millisecond') where id = $1`,
							[row.id, attempts, message, delay],
						);
					}
				}
			}
			return { claimed: rows.length, sent };
		});

	/** Drains in batches while `proceed` holds: a stop ends the loop after the batch in progress. */
	const drain = async (proceed: () => boolean): Promise<number> => {
		let total = 0;
		while (proceed()) {
			const { claimed, sent } = await cycle();
			total += sent;
			if (claimed < batchSize) break;
		}
		return total;
	};

	const flush = (): Promise<number> => drain(() => true);

	const purge = async (proceed?: () => boolean): Promise<number> => {
		if (purgeAfterMs === false) return 0;
		return purgeSent({
			db,
			olderThanMs: purgeAfterMs,
			batchSize: purgeBatchSize,
			proceed,
		});
	};

	/** Purges when the interval has passed; a failure is reported, never thrown. */
	const purgeIfDue = async (): Promise<void> => {
		if (purgeAfterMs === false || Date.now() - lastPurge < purgeIntervalMs)
			return;
		lastPurge = Date.now();
		try {
			await purge(() => running);
		} catch (error) {
			report(error);
		}
	};

	const schedule = (delay: number) => {
		if (!running) return;
		clearTimeout(timer);
		timer = setTimeout(wake, delay);
	};

	/** Runs one drain at a time; a wake during a drain asks for one more. */
	function wake(): void {
		if (!running) return;
		pending = true;
		current = current.then(async () => {
			while (running && pending) {
				pending = false;
				try {
					await drain(() => running);
				} catch (error) {
					report(error);
				}
			}
			await purgeIfDue();
			schedule(pollMs);
		});
	}

	return {
		flush,
		purge: () => purge(),
		start() {
			if (running) return Promise.resolve();
			if (starting) return starting;
			const mine = ++epoch;
			starting = (async () => {
				const off = await options.listener?.(channel, wake);
				if (epoch !== mine) {
					await off?.().catch(() => undefined);
					return;
				}
				unlisten = off;
				running = true;
				wake();
			})().finally(() => {
				starting = undefined;
			});
			return starting;
		},
		async stop() {
			epoch++;
			running = false;
			clearTimeout(timer);
			await starting?.catch(() => undefined);
			const off = unlisten;
			unlisten = undefined;
			await off?.().catch(() => undefined);
			await current;
		},
	};
}
