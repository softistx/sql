import { span } from '@softistx/telemetry';
import {
	composeInstruments,
	type Instrument,
	type SlowQueryOptions,
	slowQueryLogger,
} from '../connection';

export interface TelemetryInstrumentOptions {
	/** Put the bound parameters on the query span (`db.query.parameters`). Off by default: they can hold personal data. */
	readonly includeParameters?: boolean;
	/** Report queries slower than a threshold (default 500 ms) through `log`. */
	readonly slowQuery?: SlowQueryOptions;
	/** Name of the database, set as `db.namespace` on every span. */
	readonly database?: string;
}

type Failure = { sqlState?: unknown; code?: unknown; name?: unknown };

/** The leading verb of a statement (`select`, `insert`...), for the span name. */
function operationOf(text: string): string {
	return text.trimStart().split(/\s+/, 1)[0]?.toLowerCase() || 'query';
}

/**
 * An instrument that opens a `@softistx/telemetry` span per query and per
 * transaction (a savepoint included), `db.system=postgresql`, the statement
 * text, and on failure the SQLSTATE as `db.response.status_code`.
 */
export function telemetryInstrument(
	options: TelemetryInstrumentOptions = {},
): Instrument {
	const base: Record<string, string> = {
		'db.system': 'postgresql',
		...(options.database === undefined
			? {}
			: { 'db.namespace': options.database }),
	};
	const fail = (
		scope: { attribute(k: string, v: string): void; fail(e: unknown): void },
		error: unknown,
	) => {
		const failure = (error ?? {}) as Failure;
		if (typeof failure.sqlState === 'string')
			scope.attribute('db.response.status_code', failure.sqlState);
		if (typeof failure.code === 'string')
			scope.attribute('error.type', failure.code);
		scope.fail(error);
	};
	const tracing: Instrument = {
		query: (info, next) =>
			span(
				operationOf(info.text),
				{
					kind: 'client',
					attributes: {
						...base,
						'db.operation.name': operationOf(info.text),
						'db.query.text': info.text,
						...(options.includeParameters
							? { 'db.query.parameters': info.params.map(String) }
							: {}),
					},
				},
				async (scope) => {
					try {
						const rows = await next();
						scope.attribute('db.response.returned_rows', rows.length);
						return rows;
					} catch (error) {
						fail(scope, error);
						throw error;
					}
				},
			),
		transaction: (info, next) =>
			span(
				info.kind,
				{
					kind: 'client',
					attributes: {
						...base,
						'db.operation.name': info.kind,
						'db.transaction.attempt': info.attempt,
						...(info.isolation === undefined
							? {}
							: { 'db.transaction.isolation': info.isolation }),
					},
				},
				async (scope) => {
					try {
						return await next();
					} catch (error) {
						fail(scope, error);
						throw error;
					}
				},
			),
	};
	return options.slowQuery
		? composeInstruments(tracing, slowQueryLogger(options.slowQuery))
		: tracing;
}
