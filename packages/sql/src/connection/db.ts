import { SQL } from 'bun';
import {
	makeTx,
	resolveRetry,
	run,
	setIsolation,
	withRetry,
} from './transaction';
import { instrumentedQuery, instrumentedTransaction } from './instrument';
import type { Db, DbOptions } from './types';

/** Opens a pool over Bun.SQL. PostgreSQL only. */
export function createDb(config: string | DbOptions): Db {
	const options = typeof config === 'string' ? { url: config } : config;
	const instrument = options.instrument;
	const sql = new SQL({
		...(options.url === undefined ? {} : { url: options.url }),
		...(options.host === undefined ? {} : { hostname: options.host }),
		...(options.port === undefined ? {} : { port: options.port }),
		...(options.user === undefined ? {} : { username: options.user }),
		...(options.password === undefined ? {} : { password: options.password }),
		...(options.database === undefined ? {} : { database: options.database }),
		...(options.max === undefined ? {} : { max: options.max }),
		...(options.idleTimeoutSeconds === undefined
			? {}
			: { idleTimeout: options.idleTimeoutSeconds }),
		...(options.connectionTimeoutSeconds === undefined
			? {}
			: { connectionTimeout: options.connectionTimeoutSeconds }),
		...(options.tls === undefined ? {} : { tls: options.tls }),
		// bigint columns decode to BigInt, as the derived Zod (`z.bigint()`) expects.
		bigint: true,
		adapter: 'postgres',
	});

	return {
		query: (text, params = []) =>
			instrumentedQuery(
				instrument,
				{ text, params, inTransaction: false },
				() => run(sql, text, params),
			),
		transaction(fn, txOptions = {}) {
			return withRetry(resolveRetry(txOptions.retry), (attempt) =>
				instrumentedTransaction(
					instrument,
					{ kind: 'transaction', isolation: txOptions.isolation, attempt },
					() =>
						sql.begin(async (raw) => {
							if (txOptions.isolation !== undefined)
								await setIsolation(raw, txOptions.isolation);
							return fn(makeTx(raw, 0, instrument));
						}),
				),
			);
		},
		close: () => sql.close(),
	};
}
