import type { SQL } from 'bun';
import type { Listener } from './types';

/** The part of a Bun.SQL client a listener uses. */
export type ListenClient = Pick<SQL, 'listen' | 'close'>;

/**
 * A listener over the clients `connect` makes. Internal: `pgListener` is its
 * public form, and specs use it to observe the client.
 */
export const listenerWith =
	(connect: (url: string) => ListenClient) =>
	(url: string): Listener =>
	async (channel, onNotify) => {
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
