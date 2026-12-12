import { diffSnapshots, renderSteps } from '../migrate/diff/index';
import { emptySnapshot, snapshotOf } from '../migrate/snapshot';
import type { SchemaShape } from '../query/identity';

/** The DDL that creates the tables of a schema module from nothing, in dependency order. */
export function schemaDdl(schema: SchemaShape): string {
	return renderSteps(diffSnapshots(emptySnapshot, snapshotOf(schema)), true);
}
