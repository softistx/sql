import { UsageError } from '../errors';

/** The path of the first bigint inside `value` (`$.a[0].b`), if any. */
function bigintPath(
	value: unknown,
	path = '$',
	seen = new Set<object>(),
): string | undefined {
	if (typeof value === 'bigint') return path;
	if (typeof value !== 'object' || value === null || seen.has(value))
		return undefined;
	seen.add(value);
	const entries: [string, unknown][] = Array.isArray(value)
		? value.map((item, index) => [`[${index}]`, item])
		: Object.entries(value).map(([key, item]) => [`.${key}`, item]);
	for (const [step, item] of entries) {
		const found = bigintPath(item, path + step, seen);
		if (found !== undefined) return found;
	}
	return undefined;
}

/**
 * The JSON text of a value bound as jsonb. JSON has no bigint, so one inside
 * the value is refused with a `UsageError` naming its path, rather than the raw
 * `TypeError` `JSON.stringify` throws.
 */
export function stringifyJson(value: unknown): string {
	try {
		return JSON.stringify(value);
	} catch (error) {
		const path = bigintPath(value);
		if (path === undefined) throw error;
		throw new UsageError(
			`A bigint cannot be stored in a jsonb value (at "${path}"): JSON has no bigint, convert it to a string or a number first.`,
		);
	}
}
