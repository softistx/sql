import { SQL } from 'bun';
import type { SchemaShape } from '../query/identity';
import { nameTables } from '../schema';
import { TENANT_SETTING } from '../tenant-setting';
import { instrumentedQuery, instrumentedTransaction } from './instrument';
import { makeOperations } from './operations';
import {
	makeTx,
	resolveRetry,
	run,
	setIsolation,
	withRetry,
} from './transaction';
import type { Db, DbOptions } from './types';

/** Opens a pool over Bun.SQL. PostgreSQL only. */
export function createDb<const S extends SchemaShape = Record<never, never>>(
	config: string | DbOptions<S>,
): Db<S> {
	const options: DbOptions<S> =
		typeof config === 'string' ? { url: config } : config;
	const instrument = options.instrument;
	const names = nameTables(options.schema ?? {});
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

	const executor = {
		query: <T = Record<string, unknown>>(
			text: string,
			params: readonly unknown[] = [],
		) =>
			instrumentedQuery(
				instrument,
				{ text, params, inTransaction: false },
				() => run<T>(sql, text, params),
			),
	};
	const db: Db<S> = {
		...makeOperations<S>(
			{ executor, names, validate: options.validate, autocommit: true },
			names,
			() => db,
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
							if (txOptions.tenant !== undefined)
								await run(raw, 'select set_config($1, $2, true)', [
									TENANT_SETTING,
									txOptions.tenant,
								]);
							return fn(
								makeTx<S>(
									raw,
									{ names, instrument, validate: options.validate },
									0,
									undefined,
									txOptions.tenant,
								),
							);
						}),
				),
			);
		},
		close: () => sql.close(),
	};
	return db;
}
