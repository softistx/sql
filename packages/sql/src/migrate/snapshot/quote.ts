/** Quotes an SQL identifier. */
export const quoteIdent = (name: string): string =>
	`"${name.replaceAll('"', '""')}"`;

export const quoteString = (value: string): string =>
	`'${value.replaceAll("'", "''")}'`;

/** A default value as an SQL literal. */
export function literal(value: unknown, sqlType: string): string {
	if (typeof value === 'string' && sqlType !== 'jsonb')
		return quoteString(value);
	if (typeof value === 'number' || typeof value === 'bigint')
		return String(value);
	if (typeof value === 'boolean') return value ? 'true' : 'false';
	if (value instanceof Date) return quoteString(value.toISOString());
	return `${quoteString(JSON.stringify(value))}::jsonb`;
}
