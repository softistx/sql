import { quoteIdent as q, type TableSnapshot } from '../snapshot';
import { columnDef } from './ddl';
import type { Step } from './types';

const widenings = new Set([
	'integer>bigint',
	'integer>numeric',
	'bigint>numeric',
]);

/** A type change that cannot lose data. */
const isWidening = (from: string, to: string): boolean =>
	to === 'text' || widenings.has(`${from}>${to}`);

export function columnSteps(p: TableSnapshot, n: TableSnapshot): Step[] {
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
