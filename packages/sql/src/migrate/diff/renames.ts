import { UsageError } from '../../errors';
import {
	type CheckSnapshot,
	type ForeignKeySnapshot,
	type IndexSnapshot,
	quoteIdent as q,
	type Snapshot,
	type TableSnapshot,
	type UniqueSnapshot,
} from '../snapshot';
import { policyName } from './rls';
import type { Rename, Step } from './types';

/** Parses `--rename` values: `table.old=new` renames a column, `old=new` a table. */
export function parseRename(text: string): Rename {
	const [left, to] = text.split('=');
	if (left === undefined || to === undefined || left === '' || to === '')
		throw new UsageError(
			`Invalid rename "${text}": use table.old=new or old=new.`,
		);
	const dot = left.indexOf('.');
	if (dot < 0) return { from: left, to };
	return { table: left.slice(0, dot), from: left.slice(dot + 1), to };
}

/** The column a generated enum check is about: the identifier its expression opens with. */
const checkColumn = (expression: string): string | undefined =>
	expression.match(/^"((?:[^"]|"")*)" in /)?.[1]?.replaceAll('""', '"');

const derivedUnique = (table: string, x: UniqueSnapshot) =>
	`${table}_${x.columns.join('_')}_key`;
const derivedCheck = (table: string, x: CheckSnapshot) => {
	const column = checkColumn(x.expression);
	return column === undefined ? undefined : `${table}_${column}_check`;
};
const derivedForeignKey = (table: string, x: ForeignKeySnapshot) =>
	`${table}_${x.columns.join('_')}_fkey`;
const derivedIndex = (table: string, x: IndexSnapshot) =>
	`${table}_${x.columns.join('_')}_${x.unique ? 'key' : 'idx'}`;

/**
 * Only a name equal to the one derived from the old table (the default the
 * snapshot gives it) follows the table: `users_email_key` becomes
 * `people_email_key`, a name the author chose (`users_by_label`) is left alone.
 */
const rederive = <T extends { readonly name: string }>(
	x: T,
	derived: (table: string, x: T) => string | undefined,
	from: string,
	to: string,
): string => {
	const known = derived(from, x);
	return known !== undefined && x.name === known
		? `${to}${x.name.slice(from.length)}`
		: x.name;
};

/**
 * After `alter table from rename to to`, renames what is named after the table
 * (primary key, uniques, checks, foreign keys, indexes, the tenant policy), so a
 * later diff addresses objects that exist. Returns the table under its new name.
 */
function renameDerived(
	t: TableSnapshot,
	from: string,
	to: string,
	steps: Step[],
): TableSnapshot {
	const onTable = (oldName: string, newName: string) => {
		if (oldName !== newName)
			steps.push({
				sql: `alter table ${q(to)} rename constraint ${q(oldName)} to ${q(newName)}`,
				destructive: false,
			});
	};
	if (t.primaryKey.length > 0) onTable(`${from}_pkey`, `${to}_pkey`);
	const renamed = <T extends { readonly name: string }>(
		items: readonly T[],
		constraint: boolean,
		derived: (table: string, x: T) => string | undefined,
	): T[] =>
		items.map((x) => {
			const name = rederive(x, derived, from, to);
			if (constraint) onTable(x.name, name);
			else if (name !== x.name)
				steps.push({
					sql: `alter index ${q(x.name)} rename to ${q(name)}`,
					destructive: false,
				});
			return { ...x, name };
		});
	const uniques = renamed(t.uniques, true, derivedUnique);
	const checks = renamed(t.checks, true, derivedCheck);
	const foreignKeys = renamed(t.foreignKeys, true, derivedForeignKey);
	const indexes = renamed(t.indexes, false, derivedIndex);
	if (t.rowSecurity !== undefined)
		steps.push({
			sql: `alter policy ${q(policyName(from))} on ${q(to)} rename to ${q(policyName(to))}`,
			destructive: false,
		});
	return { ...t, name: to, uniques, checks, foreignKeys, indexes };
}

/** A table rename: the table, what is named after it, and the foreign keys that point at it. */
function renameTable(
	tables: readonly TableSnapshot[],
	r: Rename,
	steps: Step[],
	detected: readonly Rename[],
): TableSnapshot[] {
	steps.push({
		sql: `alter table ${q(r.from)} rename to ${q(r.to)}`,
		destructive: false,
		...(detected.includes(r)
			? {
					note: `table "${r.from}" renamed to "${r.to}": the dropped and the created table have the same columns`,
				}
			: {}),
	});
	return tables.map((t) => {
		const moved = t.name === r.from ? renameDerived(t, r.from, r.to, steps) : t;
		return {
			...moved,
			foreignKeys: moved.foreignKeys.map((fk) =>
				fk.refTable === r.from ? { ...fk, refTable: r.to } : fk,
			),
		};
	});
}

/** A column rename, followed through keys, indexes, foreign keys and the tenant column. */
function renameColumn(
	tables: readonly TableSnapshot[],
	r: Rename,
	steps: Step[],
): TableSnapshot[] {
	steps.push({
		sql: `alter table ${q(r.table as string)} rename column ${q(r.from)} to ${q(r.to)}`,
		destructive: false,
	});
	const swap = (cols: readonly string[]) =>
		cols.map((c) => (c === r.from ? r.to : c));
	return tables.map((t) => {
		if (t.name !== r.table) {
			return {
				...t,
				foreignKeys: t.foreignKeys.map((fk) =>
					fk.refTable === r.table
						? { ...fk, refColumns: swap(fk.refColumns) }
						: fk,
				),
			};
		}
		return {
			...t,
			columns: t.columns.map((c) =>
				c.name === r.from ? { ...c, name: r.to } : c,
			),
			primaryKey: swap(t.primaryKey),
			uniques: t.uniques.map((u) => ({ ...u, columns: swap(u.columns) })),
			indexes: t.indexes.map((i) => ({ ...i, columns: swap(i.columns) })),
			foreignKeys: t.foreignKeys.map((f) => ({
				...f,
				columns: swap(f.columns),
			})),
			...(t.rowSecurity === undefined
				? {}
				: {
						rowSecurity: {
							...t.rowSecurity,
							column:
								t.rowSecurity.column === r.from ? r.to : t.rowSecurity.column,
						},
					}),
		};
	});
}

export function applyRenames(
	prev: Snapshot,
	renames: readonly Rename[],
	steps: Step[],
	detected: readonly Rename[] = [],
): Snapshot {
	let tables = [...prev.tables];
	const used = new Set<Rename>();
	for (const r of renames.filter((x) => x.table === undefined)) {
		if (!tables.some((t) => t.name === r.from)) continue;
		used.add(r);
		tables = renameTable(tables, r, steps, detected);
	}
	for (const r of renames.filter((x) => x.table !== undefined)) {
		const table = tables.find((t) => t.name === r.table);
		if (!table?.columns.some((c) => c.name === r.from)) continue;
		used.add(r);
		tables = renameColumn(tables, r, steps);
	}
	const unused = renames.find((r) => !used.has(r));
	if (unused !== undefined)
		throw new UsageError(
			`Rename ${unused.table === undefined ? '' : `${unused.table}.`}${unused.from}=${unused.to} matches nothing in the last snapshot.`,
		);
	return { version: 1, tables };
}

const columnSignature = (t: TableSnapshot): string =>
	JSON.stringify(
		t.columns
			.map((c) => [c.name, c.type, c.notNull])
			.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
	);

/**
 * A dropped table and a created table with identical column sets, one to one,
 * are a rename: `alter table … rename to …` keeps the rows. Ambiguous matches
 * (several candidates on either side) are left as drop and create.
 */
export function detectTableRenames(
	prev: Snapshot,
	next: Snapshot,
	explicit: readonly Rename[],
): Rename[] {
	const taken = new Set(
		explicit
			.filter((r) => r.table === undefined)
			.flatMap((r) => [r.from, r.to]),
	);
	const nextNames = new Set(next.tables.map((t) => t.name));
	const prevNames = new Set(prev.tables.map((t) => t.name));
	const dropped = prev.tables.filter(
		(t) => !nextNames.has(t.name) && !taken.has(t.name),
	);
	const created = next.tables.filter(
		(t) => !prevNames.has(t.name) && !taken.has(t.name),
	);
	const found: Rename[] = [];
	for (const d of dropped) {
		const signature = columnSignature(d);
		const sameDropped = dropped.filter((x) => columnSignature(x) === signature);
		const matches = created.filter((c) => columnSignature(c) === signature);
		const [match] = matches;
		if (sameDropped.length === 1 && matches.length === 1 && match)
			found.push({ from: d.name, to: match.name });
	}
	return found;
}
