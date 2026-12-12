import { UsageError } from '../../errors';
import { nameTables, type SchemaObject } from '../../schema';
import { UNACCENT_FUNCTION } from '../../schema/search';
import { snapshotTable } from './table';
import type { Snapshot, SnapshotFeature } from './types';

export { quoteIdent } from './quote';
export type {
	CheckSnapshot,
	ColumnSnapshot,
	ForeignKeySnapshot,
	IndexSnapshot,
	RowSecuritySnapshot,
	Snapshot,
	SnapshotFeature,
	TableSnapshot,
	UniqueSnapshot,
} from './types';
export { emptySnapshot } from './types';

/**
 * Describes the tables of a schema object (usually `import * as schema`),
 * named as `createDb` names them. Tables are sorted by name; the output is deterministic.
 */
export function snapshotOf(schema: SchemaObject): Snapshot {
	const names = nameTables(schema);
	const described = names.entries().map((e) => snapshotTable(e.table, names));
	described.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	const needsUnaccent = described.some((t) =>
		t.columns.some((c) => c.generated?.includes(`${UNACCENT_FUNCTION}(`)),
	);
	const needsTenantGuard = described.some((t) => t.rowSecurity !== undefined);
	const features: SnapshotFeature[] = [
		...(needsUnaccent ? (['unaccent'] as const) : []),
		...(needsTenantGuard ? (['tenant-guard'] as const) : []),
	];
	return {
		version: 1,
		tables: described,
		...(features.length > 0 ? { features } : {}),
	};
}

export const serializeSnapshot = (snapshot: Snapshot): string =>
	`${JSON.stringify(snapshot, null, 2)}\n`;

export function parseSnapshot(text: string): Snapshot {
	const value = JSON.parse(text) as Snapshot;
	if (value.version !== 1)
		throw new UsageError(
			`Unsupported snapshot version ${String(value.version)}`,
		);
	return value;
}
