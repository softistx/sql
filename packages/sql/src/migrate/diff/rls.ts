import { TENANT_NOT_SET_SQLSTATE } from '../../errors/errors';
import { TENANT_SETTING } from '../../tenant-setting';
import { quoteIdent as q, type RowSecuritySnapshot } from '../snapshot';
import type { Step } from './types';

export const policyName = (table: string): string => `${table}_tenant`;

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

export function enableRls(table: string, rs: RowSecuritySnapshot): Step[] {
	const t = q(table);
	return [
		{ sql: `alter table ${t} enable row level security`, destructive: false },
		{ sql: `alter table ${t} force row level security`, destructive: false },
		policySql(table, rs),
	];
}

/** A policy written before the helper existed is replaced by one that calls it. */
export function recreatePolicy(table: string, rs: RowSecuritySnapshot): Step[] {
	return [
		{
			sql: `drop policy ${q(policyName(table))} on ${q(table)}`,
			destructive: false,
		},
		policySql(table, rs),
	];
}

/** The helper that turns an unset `app.tenant` into an explicit error instead of an empty result. */
export function tenantGuardSteps(): Step[] {
	return [
		{
			sql: `create or replace function ${q(TENANT_FUNCTION)}() returns text language plpgsql stable as $$ declare v text := nullif(current_setting('${TENANT_SETTING}', true), ''); begin if v is null then raise exception 'tenant-not-set: ${TENANT_SETTING} is not set; run the query in db.transaction(fn, { tenant })' using errcode = '${TENANT_NOT_SET_SQLSTATE}'; end if; return v; end $$`,
			destructive: false,
		},
	];
}

export function disableRls(table: string): Step[] {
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
