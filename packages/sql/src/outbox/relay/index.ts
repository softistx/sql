import { SQL } from 'bun';
import { drain } from './claim';
import { createRelayContext } from './context';
import { purge } from './schedule';
import { start } from './start';
import { stop } from './stop';
import type { Listener, OutboxRelayOptions } from './types';

export type {
	Listener,
	OutboxPort,
	OutboxRecord,
	OutboxRelayOptions,
} from './types';

/** A LISTEN on its own connection (Bun.SQL), closed by the returned function. */
export function pgListener(
	url: string,
	/** How the client is made; a seam for specs. */
	connect: (url: string) => Pick<SQL, 'listen' | 'close'> = (target) =>
		new SQL({ url: target, max: 1, adapter: 'postgres' }),
): Listener {
	return async (channel, onNotify) => {
		const sql = connect(url);
		try {
			await sql.listen(channel, () => onNotify());
		} catch (error) {
			// The client is not handed back, so nobody else can close it.
			await sql.close().catch(() => undefined);
			throw error;
		}
		return () => sql.close();
	};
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

export function createOutboxRelay(options: OutboxRelayOptions): OutboxRelay {
	const ctx = createRelayContext(options);
	return {
		flush: () => drain(ctx, () => true),
		purge: () => purge(ctx),
		start: () => start(ctx),
		stop: () => stop(ctx),
	};
}
