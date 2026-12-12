import type { IndexSnapshot, TableSnapshot } from '../snapshot';

export const sameJson = (a: unknown, b: unknown): boolean =>
	JSON.stringify(a) === JSON.stringify(b);

interface Named {
	readonly name: string;
}

/** Items of `prev` missing from `next` or changed, and items of `next` new or changed. */
export function changes<T extends Named>(
	prev: readonly T[],
	next: readonly T[],
): { drop: T[]; add: T[] } {
	const drop = prev.filter((p) => {
		const n = next.find((x) => x.name === p.name);
		return n === undefined || !sameJson(n, p);
	});
	const add = next.filter((n) => {
		const p = prev.find((x) => x.name === n.name);
		return p === undefined || !sameJson(n, p);
	});
	return { drop, add };
}

/** Index changes; a rebuilt generated column takes its indexes with it. */
export function indexChanges(
	p: TableSnapshot,
	n: TableSnapshot,
): { drop: IndexSnapshot[]; add: IndexSnapshot[] } {
	const { drop, add } = changes(p.indexes, n.indexes);
	const rebuilt = new Set(
		n.columns
			.filter((c) => {
				const old = p.columns.find((x) => x.name === c.name);
				return old !== undefined && old.generated !== c.generated;
			})
			.map((c) => c.name),
	);
	const touched = (x: IndexSnapshot) => x.columns.some((c) => rebuilt.has(c));
	for (const x of p.indexes) if (touched(x) && !drop.includes(x)) drop.push(x);
	for (const x of n.indexes) if (touched(x) && !add.includes(x)) add.push(x);
	return { drop, add };
}
