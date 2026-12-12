import type { Db } from '../../connection';
import type { SchemaShape } from '../../query/identity';
import {
	DEFAULT_PURGE_AFTER_MS,
	DEFAULT_PURGE_BATCH_SIZE,
	DEFAULT_PURGE_INTERVAL_MS,
} from '../purge';
import { DEFAULT_CHANNEL } from '../table';
import type { OutboxPort, OutboxRecord, OutboxRelayOptions } from './types';

/** What changes while the relay runs. */
export interface RelayState {
	lastPurge: number;
	running: boolean;
	timer: ReturnType<typeof setTimeout> | undefined;
	unlisten: (() => Promise<void>) | undefined;
	current: Promise<unknown>;
	pending: boolean;
	starting: Promise<void> | undefined;
	/** Bumped by `stop()`: a `start()` still subscribing sees it changed and unsubscribes. */
	epoch: number;
}

/** The resolved options and the state of one relay, passed to its functions. */
export interface RelayContext {
	readonly options: OutboxRelayOptions;
	readonly db: Db<SchemaShape>;
	readonly port: OutboxPort;
	readonly channel: string;
	readonly pollMs: number;
	readonly batchSize: number;
	readonly maxAttempts: number;
	readonly baseMs: number;
	readonly maxMs: number;
	readonly purgeAfterMs: number | false;
	readonly purgeIntervalMs: number;
	readonly purgeBatchSize: number;
	readonly state: RelayState;
	report(error: unknown, record?: OutboxRecord): void;
}

export function createRelayContext(options: OutboxRelayOptions): RelayContext {
	return {
		options,
		db: options.db,
		port: options.port,
		channel: options.channel ?? DEFAULT_CHANNEL,
		pollMs: options.pollIntervalMs ?? 5000,
		batchSize: options.batchSize ?? 50,
		maxAttempts: options.maxAttempts ?? 10,
		baseMs: options.backoff?.baseMs ?? 500,
		maxMs: options.backoff?.maxMs ?? 60_000,
		purgeAfterMs: options.purgeAfterMs ?? DEFAULT_PURGE_AFTER_MS,
		purgeIntervalMs: options.purgeIntervalMs ?? DEFAULT_PURGE_INTERVAL_MS,
		purgeBatchSize: options.purgeBatchSize ?? DEFAULT_PURGE_BATCH_SIZE,
		state: {
			lastPurge: 0,
			running: false,
			timer: undefined,
			unlisten: undefined,
			current: Promise.resolve(),
			pending: false,
			starting: undefined,
			epoch: 0,
		},
		report(error, record) {
			try {
				options.onError?.(error, record);
			} catch {
				// A throwing hook must not stop the relay.
			}
		},
	};
}
