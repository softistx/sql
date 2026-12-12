import { UsageError } from '../errors';
import { TENANT_NOT_SET_SQLSTATE } from '../errors/errors';
import { UNACCENT_FUNCTION } from '../schema/search';
import {
	type ColumnSnapshot,
	type ForeignKeySnapshot,
	type IndexSnapshot,
	quoteIdent as q,
	type RowSecuritySnapshot,
	type Snapshot,
	type TableSnapshot,
} from './snapshot';

export interface Step {
	readonly sql: string;
	/** Set on a step that can lose data or fail on existing rows: why it needs review. */
	readonly review?: string;
	/** True when the step destroys data (drop table or column, type narrowing). */
	readonly destructive: boolean;
	/** Set on a step the diff inferred (a detected table rename), for the output and the file. */
	readonly note?: string;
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
		throw new UsageError(
			`Invalid rename "${text}": use table.old=new or old=new.`,
		);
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
	return `${q(c.name)} ${c.type}${
		c.generated === undefined
			? ''
			: ` generated always as (${c.generated}) stored`
	}${c.notNull ? ' not null' : ''}${
		c.default === undefined ? '' : ` default ${c.default}`
	}`;
}

const fkSql = (table: string, fk: ForeignKeySnapshot): string =>
	`alter table ${q(table)} add constraint ${q(fk.name)} foreign key (${list(fk.columns)}) references ${q(fk.refTable)} (${list(fk.refColumns)}) on delete ${fk.onDelete} on update ${fk.onUpdate}`;

const indexSql = (table: string, ix: IndexSnapshot): string =>
	`create ${ix.unique ? 'unique ' : ''}index ${q(ix.name)} on ${q(table)}${
		ix.method === undefined ? '' : ` using ${ix.method}`
	} (${list(ix.columns)})${ix.where === undefined ? '' : ` where ${ix.where}`}`;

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

/** The setting repositories set (`set_config`) for the tenant of a scoped call. */
export const TENANT_SETTING = 'app.tenant';

const policyName = (table: string): string => `${table}_tenant`;

/** The generated helper the policies call; it raises `tenant-not-set` (SQLSTATE `TN001`). */
export const TENANT_FUNCTION = 'softistx_sql_tenant';

/** The policy reads the tenant through the helper: unset or empty (a pooled connection) raises. */
function policyCondition(rs: RowSecuritySnapshot): string {
	return `${q(rs.column)} = ${q(TENANT_FUNCTION)}()::${rs.type}`;
}

function policySql(table: string, rs: RowSecuritySnapshot): Step {
	const cond = policyCondition(rs);
	return {
		sql: `create policy ${q(policyName(table))} on ${q(table)} using (${cond}) with check (${cond})`,
		destructive: false,
	};
}

function enableRls(table: string, rs: RowSecuritySnapshot): Step[] {
	const t = q(table);
	return [
		{ sql: `alter table ${t} enable row level security`, destructive: false },
		{ sql: `alter table ${t} force row level security`, destructive: false },
		policySql(table, rs),
	];
}

/** A policy written before the helper existed is replaced by one that calls it. */
function recreatePolicy(table: string, rs: RowSecuritySnapshot): Step[] {
	return [
		{
			sql: `drop policy ${q(policyName(table))} on ${q(table)}`,
			destructive: false,
		},
		policySql(table, rs),
	];
}

/** The helper that turns an unset `app.tenant` into an explicit error instead of an empty result. */
function tenantGuardSteps(): Step[] {
	return [
		{
			sql: `create or replace function ${q(TENANT_FUNCTION)}() returns text language plpgsql stable as $$ declare v text := nullif(current_setting('${TENANT_SETTING}', true), ''); begin if v is null then raise exception 'tenant-not-set: ${TENANT_SETTING} is not set; run the query in db.transaction(fn, { tenant })' using errcode = '${TENANT_NOT_SET_SQLSTATE}'; end if; return v; end $$`,
			destructive: false,
		},
	];
}

function disableRls(table: string): Step[] {
	const t = q(table);
	return [
		{
			sql: `drop policy ${q(policyName(table))} on ${t}`,
			destructive: false,
			review: `removes row-level security from ${table}: its rows are no longer isolated by tenant`,
		},
		{ sql: `alter table ${t} no force row level security`, destructive: false },
		{ sql: `alter table ${t} disable row level security`, destructive: false },
	];
}

/** The extension and the immutable wrapper that generated columns can call. */
function unaccentSteps(): Step[] {
	return [
		{ sql: 'create extension if not exists unaccent', destructive: false },
		{
			sql: `create or replace function ${q(UNACCENT_FUNCTION)}(text) returns text language sql immutable parallel safe strict as $$ select public.unaccent('public.unaccent'::regdictionary, $1) $$`,
			destructive: false,
		},
	];
}

/** `<old>_rest` becomes `<new>_rest`; a name that does not start with the table's is the author's own. */
const rederive = (name: string, from: string, to: string): string =>
	name.startsWith(`${from}_`) ? `${to}${name.slice(from.length)}` : name;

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
	): T[] =>
		items.map((x) => {
			const name = rederive(x.name, from, to);
			if (constraint) onTable(x.name, name);
			else if (name !== x.name)
				steps.push({
					sql: `alter index ${q(x.name)} rename to ${q(name)}`,
					destructive: false,
				});
			return { ...x, name };
		});
	const uniques = renamed(t.uniques, true);
	const checks = renamed(t.checks, true);
	const foreignKeys = renamed(t.foreignKeys, true);
	const indexes = renamed(t.indexes, false);
	if (t.rowSecurity !== undefined)
		steps.push({
			sql: `alter policy ${q(policyName(from))} on ${q(to)} rename to ${q(policyName(to))}`,
			destructive: false,
		});
	return { ...t, name: to, uniques, checks, foreignKeys, indexes };
}

function applyRenames(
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
		steps.push({
			sql: `alter table ${q(r.from)} rename to ${q(r.to)}`,
			destructive: false,
			...(detected.includes(r)
				? {
						note: `table "${r.from}" renamed to "${r.to}": the dropped and the created table have the same columns`,
					}
				: {}),
		});
		tables = tables.map((t) => {
			const moved =
				t.name === r.from ? renameDerived(t, r.from, r.to, steps) : t;
			return {
				...moved,
				foreignKeys: moved.foreignKeys.map((fk) =>
					fk.refTable === r.from ? { ...fk, refTable: r.to } : fk,
				),
			};
		});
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
function detectTableRenames(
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

/** Index changes; a rebuilt generated column takes its indexes with it. */
function indexChanges(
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

/**
 * Orders the DDL that turns `prev` into `next`: renames, tables, constraint and
 * index drops, column changes, then additions and foreign keys, and last the
 * destructive steps. A table rename is only inferred when one dropped and one
 * created table have the same columns; it is marked for review.
 */
export function diffSnapshots(
	prev: Snapshot,
	next: Snapshot,
	options: DiffOptions = {},
): Step[] {
	const steps: Step[] = [];
	if (
		next.features?.includes('unaccent') === true &&
		prev.features?.includes('unaccent') !== true
	)
		steps.push(...unaccentSteps());
	const guardAdded =
		next.features?.includes('tenant-guard') === true &&
		prev.features?.includes('tenant-guard') !== true;
	if (guardAdded) steps.push(...tenantGuardSteps());
	const explicit = options.renames ?? [];
	const detected = detectTableRenames(prev, next, explicit);
	const base = applyRenames(prev, [...detected, ...explicit], steps, detected);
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
		const ix = indexChanges(p, n);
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
		for (const x of indexChanges(p, n).add)
			steps.push({ sql: indexSql(n.name, x), destructive: false });
	for (const t of created)
		for (const fk of t.foreignKeys)
			steps.push({ sql: fkSql(t.name, fk), destructive: false });
	for (const { p, n } of kept)
		for (const fk of changes(p.foreignKeys, n.foreignKeys).add)
			steps.push({ sql: fkSql(n.name, fk), destructive: false });

	// Row-level security: after the columns and keys it reads exist.
	for (const t of created)
		if (t.rowSecurity !== undefined)
			steps.push(...enableRls(t.name, t.rowSecurity));
	for (const { p, n } of kept) {
		if (sameJson(p.rowSecurity, n.rowSecurity)) {
			if (guardAdded && n.rowSecurity !== undefined)
				steps.push(...recreatePolicy(n.name, n.rowSecurity));
			continue;
		}
		if (p.rowSecurity !== undefined) steps.push(...disableRls(n.name));
		if (n.rowSecurity !== undefined)
			steps.push(...enableRls(n.name, n.rowSecurity));
	}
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
		if (old !== undefined && old.generated !== c.generated) {
			// A generated expression cannot be altered: the column is rebuilt from its sources.
			steps.push({
				sql: `alter table ${table} drop column ${q(c.name)}`,
				destructive: false,
				review: `rebuilds ${n.name}.${c.name}: its expression changed, the values are recomputed`,
			});
			steps.push({
				sql: `alter table ${table} add column ${columnDef(c)}`,
				destructive: false,
			});
			continue;
		}
		if (old === undefined) {
			steps.push({
				sql: `alter table ${table} add column ${columnDef(c)}`,
				destructive: false,
				...(c.notNull && c.default === undefined && c.generated === undefined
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
			if (s.note !== undefined && !s.destructive)
				return `-- REVIEW: detected rename, ${s.note}\n${body}`;
			if (s.destructive && !allowDestructive)
				return `-- REVIEW: ${s.review ?? 'destructive step'}. Uncomment to apply.\n${body
					.split('\n')
					.map((l) => `-- ${l}`)
					.join('\n')}`;
			return s.review === undefined ? body : `-- REVIEW: ${s.review}\n${body}`;
		})
		.join('\n\n')}\n`;
}
