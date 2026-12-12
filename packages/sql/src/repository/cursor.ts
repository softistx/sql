import { InvalidCursorError } from '../errors';
import { and, type Expr, eq, gt, lt, or } from '../query';
import type { ColRef } from '../schema';

export interface OrderColumn {
	readonly key: string;
	readonly ref: ColRef;
	readonly dir: 'asc' | 'desc';
}

type Tagged = { t: 'd' | 'b' | 'v'; v: unknown };

function tag(value: unknown): Tagged {
	if (value instanceof Date) return { t: 'd', v: value.toISOString() };
	if (typeof value === 'bigint') return { t: 'b', v: value.toString() };
	return { t: 'v', v: value };
}

function untag(item: unknown): unknown {
	if (typeof item !== 'object' || item === null) throw new InvalidCursorError();
	const { t, v } = item as Tagged;
	if (t === 'd' && typeof v === 'string') {
		const date = new Date(v);
		if (Number.isNaN(date.getTime())) throw new InvalidCursorError();
		return date;
	}
	if (t === 'b' && typeof v === 'string') {
		try {
			return BigInt(v);
		} catch {
			throw new InvalidCursorError();
		}
	}
	if (
		t === 'v' &&
		(typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
	)
		return v;
	throw new InvalidCursorError();
}

/** An opaque base64url cursor over the values of the order columns. */
export function encodeCursor(values: readonly unknown[]): string {
	return Buffer.from(JSON.stringify(values.map(tag))).toString('base64url');
}

export function decodeCursor(cursor: string, size: number): unknown[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
	} catch {
		throw new InvalidCursorError();
	}
	if (!Array.isArray(parsed) || parsed.length !== size)
		throw new InvalidCursorError();
	return parsed.map(untag);
}

/**
 * Rows strictly after `values` in the order of `columns` (ties broken by the
 * next column): `a > x or (a = x and b > y) or ...`.
 */
export function keysetAfter(
	columns: readonly OrderColumn[],
	values: readonly unknown[],
): Expr {
	const branches = columns.map((column, i) => {
		const earlier = columns
			.slice(0, i)
			.map((c, j) => eq(c.ref, values[j] as never));
		const compare = column.dir === 'asc' ? gt : lt;
		return and(...earlier, compare(column.ref, values[i] as never));
	});
	return or(...branches);
}
