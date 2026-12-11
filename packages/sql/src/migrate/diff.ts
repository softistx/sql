import {
	type ColumnSnapshot,
	type ForeignKeySnapshot,
	type IndexSnapshot,
	quoteIdent as q,
	type Snapshot,
	type TableSnapshot,
} from './snapshot';

export interface Step {
	readonly sql: string;
	/** Set on a step that can lose data or fail on existing rows: why it needs review. */
	readonly review?: string;
	/** True when the step destroys data (drop table or column, type narrowing). */
	readonly destructive: boolean;
}

export interface Rename {
	/** Set for a column rename; absent for a table rename. */
	readonly table?: string;
	readonly from: string;
	readonly to: string;
}

export interface DiffOptions {
	readonly renames?: readonly Rename[];
}

/** Parses `--rename` values: `table.old=new` renames a column, `old=new` a table. */
export function parseRename(text: string): Rename {
	const [left, to] = text.split('=');
	if (left === undefined || to === undefined || left === '' || to === '')
		throw new Error(`Invalid rename "${text}": use table.old=new or old=new.`);
	const dot = left.indexOf('.');
	if (dot < 0) return { from: left, to };
	return { table: left.slice(0, dot), from: left.slice(dot + 1), to };
}

const list = (cols: readonly string[]): string => cols.map(q).join(', ');

const widenings = new Set([
	'integer>bigint',
	'integer>numeric',
	'bigint>numeric',
]);

/** A type change that cannot lose data. */
const isWidening = (from: string, to: string): boolean =>
	to === 'text' || widenings.has(`${from}>${to}`);

function columnDef(c: ColumnSnapshot): string {
	return `${q(c.name)} ${c.type}${c.notNull ? ' not null' : ''}${
		c.default === undefined ? '' : ` default ${c.default}`
	}`;
}

const fkSql = (table: string, fk: ForeignKeySnapshot): string =>
	`alter table ${q(table)} add constraint ${q(fk.name)} foreign key (${list(fk.columns)}) references ${q(fk.refTable)} (${list(fk.refColumns)}) on delete ${fk.onDelete} on update ${fk.onUpdate}`;

const indexSql = (table: string, ix: IndexSnapshot): string =>
	`create ${ix.unique ? 'unique ' : ''}index ${q(ix.name)} on ${q(table)} (${list(ix.columns)})${
		ix.where === undefined ? '' : ` where ${ix.where}`
	}`;

function createTable(t: TableSnapshot): string {
	const lines = t.columns.map(columnDef);
	if (t.primaryKey.length > 0)
		lines.push(
			`constraint ${q(`${t.name}_pkey`)} primary key (${list(t.primaryKey)})`,
		);
	for (const u of t.uniques)
		lines.push(`constraint ${q(u.name)} unique (${list(u.columns)})`);
	for (const c of t.checks)
		lines.push(`constraint ${q(c.name)} check (${c.expression})`);
	return `create table ${q(t.name)} (\n\t${lines.join(',\n\t')}\n)`;
}

function applyRenames(
	prev: Snapshot,
	renames: readonly Rename[],
	steps: Step[],
): Snapshot {
	let tables = [...prev.tables];
	const used = new Set<Rename>();
	for (const r of renames.filter((x) => x.table === undefined)) {
		if (!tables.some((t) => t.name === r.from)) continue;
		used.add(r);
		steps.push({
			sql: `alter table ${q(r.from)} rename to ${q(r.to)}`,
			destructive: false,
		});
		tables = tables.map((t) => ({
			...t,
			name: t.name === r.from ? r.to : t.name,
			foreignKeys: t.foreignKeys.map((fk) =>
				fk.refTable === r.from ? { ...fk, refTable: r.to } : fk,
			),
		}));
	}
	for (const r of renames.filter((x) => x.table !== undefined)) {
		const table = tables.find((t) => t.name === r.table);
		if (!table?.columns.some((c) => c.name === r.from)) continue;
		used.add(r);
		steps.push({
			sql: `alter table ${q(r.table as string)} rename column ${q(r.from)} to ${q(r.to)}`,
			destructive: false,
		});
		const swap = (cols: readonly string[]) =>
			cols.map((c) => (c === r.from ? r.to : c));
		tables = tables.map((t) => {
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
			};
		});
	}
	const unused = renames.find((r) => !used.has(r));
	if (unused !== undefined)
		throw new Error(
			`Rename ${unused.table === undefined ? '' : `${unused.table}.`}${unused.from}=${unused.to} matches nothing in the last snapshot.`,
		);
	return { version: 1, tables };
}

const sameJson = (a: unknown, b: unknown): boolean =>
	JSON.stringify(a) === JSON.stringify(b);

interface Named {
	readonly name: string;
}

/** Items of `prev` missing from `next` or changed, and items of `next` new or changed. */
function changes<T extends Named>(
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

/**
 * Orders the DDL that turns `prev` into `next`: renames, tables, constraint and
 * index drops, column changes, then additions and foreign keys, and last the
 * destructive steps. Nothing is guessed to be a rename.
 */
export function diffSnapshots(
	prev: Snapshot,
	next: Snapshot,
	options: DiffOptions = {},
): Step[] {
	const steps: Step[] = [];
	const base = applyRenames(prev, options.renames ?? [], steps);
	const prevByName = new Map(base.tables.map((t) => [t.name, t]));
	const nextByName = new Map(next.tables.map((t) => [t.name, t]));
	const created = next.tables.filter((t) => !prevByName.has(t.name));
	const dropped = base.tables.filter((t) => !nextByName.has(t.name));
	const kept = next.tables.flatMap((t) => {
		const p = prevByName.get(t.name);
		return p === undefined ? [] : [{ p, n: t }];
	});

	for (const t of created)
		steps.push({ sql: createTable(t), destructive: false });

	// Constraints and indexes that go away or change, before the columns move.
	for (const { p, n } of kept) {
		const fk = changes(p.foreignKeys, n.foreignKeys);
		for (const x of fk.drop)
			steps.push({
				sql: `alter table ${q(p.name)} drop constraint ${q(x.name)}`,
				destructive: false,
			});
		const ix = changes(p.indexes, n.indexes);
		for (const x of ix.drop)
			steps.push({ sql: `drop index ${q(x.name)}`, destructive: false });
		for (const group of [
			changes(p.uniques, n.uniques),
			changes(p.checks, n.checks),
		])
			for (const x of group.drop)
				steps.push({
					sql: `alter table ${q(p.name)} drop constraint ${q(x.name)}`,
					destructive: false,
				});
		if (!sameJson(p.primaryKey, n.primaryKey) && p.primaryKey.length > 0)
			steps.push({
				sql: `alter table ${q(p.name)} drop constraint ${q(`${p.name}_pkey`)}`,
				destructive: false,
			});
	}
	for (const t of dropped)
		for (const fk of t.foreignKeys)
			steps.push({
				sql: `alter table ${q(t.name)} drop constraint ${q(fk.name)}`,
				destructive: false,
			});

	for (const { p, n } of kept) steps.push(...columnSteps(p, n));

	for (const { p, n } of kept) {
		if (!sameJson(p.primaryKey, n.primaryKey) && n.primaryKey.length > 0)
			steps.push({
				sql: `alter table ${q(n.name)} add constraint ${q(`${n.name}_pkey`)} primary key (${list(n.primaryKey)})`,
				destructive: false,
			});
		for (const x of changes(p.uniques, n.uniques).add)
			steps.push({
				sql: `alter table ${q(n.name)} add constraint ${q(x.name)} unique (${list(x.columns)})`,
				destructive: false,
			});
		for (const x of changes(p.checks, n.checks).add)
			steps.push({
				sql: `alter table ${q(n.name)} add constraint ${q(x.name)} check (${x.expression})`,
				destructive: false,
			});
	}
	for (const t of created) {
		for (const x of t.indexes)
			steps.push({ sql: indexSql(t.name, x), destructive: false });
	}
	for (const { p, n } of kept)
		for (const x of changes(p.indexes, n.indexes).add)
			steps.push({ sql: indexSql(n.name, x), destructive: false });
	for (const t of created)
		for (const fk of t.foreignKeys)
			steps.push({ sql: fkSql(t.name, fk), destructive: false });
	for (const { p, n } of kept)
		for (const fk of changes(p.foreignKeys, n.foreignKeys).add)
			steps.push({ sql: fkSql(n.name, fk), destructive: false });

	for (const { p, n } of kept)
		for (const c of p.columns)
			if (!n.columns.some((x) => x.name === c.name))
				steps.push({
					sql: `alter table ${q(p.name)} drop column ${q(c.name)}`,
					destructive: true,
					review: `drops column ${p.name}.${c.name} and its data`,
				});
	for (const t of dropped)
		steps.push({
			sql: `drop table ${q(t.name)}`,
			destructive: true,
			review: `drops table ${t.name} and its data`,
		});
	return steps;
}

function columnSteps(p: TableSnapshot, n: TableSnapshot): Step[] {
	const steps: Step[] = [];
	const table = q(n.name);
	for (const c of n.columns) {
		const old = p.columns.find((x) => x.name === c.name);
		if (old === undefined) {
			steps.push({
				sql: `alter table ${table} add column ${columnDef(c)}`,
				destructive: false,
				...(c.notNull && c.default === undefined
					? {
							review: `adds not null column ${n.name}.${c.name} without a default: fails when the table has rows`,
						}
					: {}),
			});
			continue;
		}
		const col = `alter table ${table} alter column ${q(c.name)}`;
		if (old.type !== c.type) {
			const narrowing = !isWidening(old.type, c.type);
			steps.push({
				sql: `${col} type ${c.type} using ${q(c.name)}::${c.type}`,
				destructive: narrowing,
				...(narrowing
					? {
							review: `changes ${n.name}.${c.name} from ${old.type} to ${c.type}, which can lose data`,
						}
					: {}),
			});
		}
		if (old.default !== c.default)
			steps.push({
				sql:
					c.default === undefined
						? `${col} drop default`
						: `${col} set default ${c.default}`,
				destructive: false,
			});
		if (old.notNull !== c.notNull)
			steps.push({
				sql: `${col} ${c.notNull ? 'set' : 'drop'} not null`,
				destructive: false,
				...(c.notNull
					? {
							review: `${n.name}.${c.name} set not null fails on existing nulls`,
						}
					: {}),
			});
	}
	return steps;
}

/** Renders steps as a SQL file. Destructive steps are commented out unless allowed. */
export function renderSteps(
	steps: readonly Step[],
	allowDestructive = false,
): string {
	return `${steps
		.map((s) => {
			const body = `${s.sql};`;
			if (s.destructive && !allowDestructive)
				return `-- REVIEW: ${s.review ?? 'destructive step'}. Uncomment to apply.\n${body
					.split('\n')
					.map((l) => `-- ${l}`)
					.join('\n')}`;
			return s.review === undefined ? body : `-- REVIEW: ${s.review}\n${body}`;
		})
		.join('\n\n')}\n`;
}
