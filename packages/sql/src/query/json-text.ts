import { UsageError } from '../errors';

/**
 * The JSON text of a value bound as jsonb. JSON has no bigint, so one inside
 * the value is refused with a `UsageError` rather than the raw `TypeError`
 * `JSON.stringify` throws.
 */
export function stringifyJson(value: unknown): string {
	return JSON.stringify(value, (key, inner: unknown) => {
		if (typeof inner === 'bigint')
			throw new UsageError(
				`A bigint cannot be stored in a jsonb value${key === '' ? '' : ` (at "${key}")`}: JSON has no bigint, convert it to a string or a number first.`,
			);
		return inner;
	});
}
