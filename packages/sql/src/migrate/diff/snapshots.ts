import {
	quoteIdent as q,
	type Snapshot,
	type TableSnapshot,
} from '../snapshot';
import { changes, indexChanges, sameJson } from './changes';
import { columnSteps } from './columns';
import { createTable, fkSql, indexSql, list, unaccentSteps } from './ddl';
import { applyRenames, detectTableRenames } from './renames';
import { disableRls, enableRls, recreatePolicy, tenantGuardSteps } from './rls';
import type { DiffOptions, Step } from './types';

/** A table present in both snapshots: its previous and its next shape. */
interface Kept {
	readonly p: TableSnapshot;
	readonly n: TableSnapshot;
}

const step = (sql: string): Step => ({ sql, destructive: false });

/** Constraints and indexes that go away or change, before the columns move. */
function dropSteps(kept: readonly Kept[], dropped: TableSnapshot[]): Step[] {
	const steps: Step[] = [];
	for (const { p, n } of kept) {
		const fk = changes(p.foreignKeys, n.foreignKeys);
		for (const x of fk.drop)
			steps.push(step(`alter table ${q(p.name)} drop constraint ${q(x.name)}`));
		const ix = indexChanges(p, n);
		for (const x of ix.drop) steps.push(step(`drop index ${q(x.name)}`));
		for (const group of [
			changes(p.uniques, n.uniques),
			changes(p.checks, n.checks),
		])
			for (const x of group.drop)
				steps.push(
					step(`alter table ${q(p.name)} drop constraint ${q(x.name)}`),
				);
		if (!sameJson(p.primaryKey, n.primaryKey) && p.primaryKey.length > 0)
			steps.push(
				step(`alter table ${q(p.name)} drop constraint ${q(`${p.name}_pkey`)}`),
			);
	}
	for (const t of dropped)
		for (const fk of t.foreignKeys)
			steps.push(
				step(`alter table ${q(t.name)} drop constraint ${q(fk.name)}`),
			);
	return steps;
}

/** Keys and checks of the kept tables, once their columns have moved. */
function constraintSteps(kept: readonly Kept[]): Step[] {
	const steps: Step[] = [];
	for (const { p, n } of kept) {
		if (!sameJson(p.primaryKey, n.primaryKey) && n.primaryKey.length > 0)
			steps.push(
				step(
					`alter table ${q(n.name)} add constraint ${q(`${n.name}_pkey`)} primary key (${list(n.primaryKey)})`,
				),
			);
		for (const x of changes(p.uniques, n.uniques).add)
			steps.push(
				step(
					`alter table ${q(n.name)} add constraint ${q(x.name)} unique (${list(x.columns)})`,
				),
			);
		for (const x of changes(p.checks, n.checks).add)
			steps.push(
				step(
					`alter table ${q(n.name)} add constraint ${q(x.name)} check (${x.expression})`,
				),
			);
	}
	return steps;
}

/** Indexes, then foreign keys, of the created and the kept tables. */
function indexAndKeySteps(
	created: readonly TableSnapshot[],
	kept: readonly Kept[],
): Step[] {
	const steps: Step[] = [];
	for (const t of created)
		for (const x of t.indexes) steps.push(step(indexSql(t.name, x)));
	for (const { p, n } of kept)
		for (const x of indexChanges(p, n).add)
			steps.push(step(indexSql(n.name, x)));
	for (const t of created)
		for (const fk of t.foreignKeys) steps.push(step(fkSql(t.name, fk)));
	for (const { p, n } of kept)
		for (const fk of changes(p.foreignKeys, n.foreignKeys).add)
			steps.push(step(fkSql(n.name, fk)));
	return steps;
}

/** Row-level security: after the columns and keys it reads exist. */
function rlsSteps(
	created: readonly TableSnapshot[],
	kept: readonly Kept[],
	guardAdded: boolean,
): Step[] {
	const steps: Step[] = [];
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
	return steps;
}

/** The destructive steps, last: dropped columns, then dropped tables. */
function destructiveSteps(
	kept: readonly Kept[],
	dropped: readonly TableSnapshot[],
): Step[] {
	const steps: Step[] = [];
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

	for (const t of created) steps.push(step(createTable(t)));
	steps.push(...dropSteps(kept, dropped));
	for (const { p, n } of kept) steps.push(...columnSteps(p, n));
	steps.push(...constraintSteps(kept));
	steps.push(...indexAndKeySteps(created, kept));
	steps.push(...rlsSteps(created, kept, guardAdded));
	steps.push(...destructiveSteps(kept, dropped));
	return steps;
}
