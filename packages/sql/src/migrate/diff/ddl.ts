import { UNACCENT_FUNCTION } from '../../schema/search';
import {
	type ColumnSnapshot,
	type ForeignKeySnapshot,
	type IndexSnapshot,
	quoteIdent as q,
	type TableSnapshot,
} from '../snapshot';
import type { Step } from './types';

export const list = (cols: readonly string[]): string => cols.map(q).join(', ');

export function columnDef(c: ColumnSnapshot): string {
	return `${q(c.name)} ${c.type}${
		c.generated === undefined
			? ''
			: ` generated always as (${c.generated}) stored`
	}${c.notNull ? ' not null' : ''}${
		c.default === undefined ? '' : ` default ${c.default}`
	}`;
}

export const fkSql = (table: string, fk: ForeignKeySnapshot): string =>
	`alter table ${q(table)} add constraint ${q(fk.name)} foreign key (${list(fk.columns)}) references ${q(fk.refTable)} (${list(fk.refColumns)}) on delete ${fk.onDelete} on update ${fk.onUpdate}`;

export const indexSql = (table: string, ix: IndexSnapshot): string =>
	`create ${ix.unique ? 'unique ' : ''}index ${q(ix.name)} on ${q(table)}${
		ix.method === undefined ? '' : ` using ${ix.method}`
	} (${list(ix.columns)})${ix.where === undefined ? '' : ` where ${ix.where}`}`;

export function createTable(t: TableSnapshot): string {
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

/** The extension and the immutable wrapper that generated columns can call. */
export function unaccentSteps(): Step[] {
	return [
		{ sql: 'create extension if not exists unaccent', destructive: false },
		{
			sql: `create or replace function ${q(UNACCENT_FUNCTION)}(text) returns text language sql immutable parallel safe strict as $$ select public.unaccent('public.unaccent'::regdictionary, $1) $$`,
			destructive: false,
		},
	];
}
