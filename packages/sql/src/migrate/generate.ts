import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { UsageError } from '../errors';
import { nameTables, type SchemaObject } from '../schema';
import {
	type DiffOptions,
	diffSnapshots,
	renderSteps,
	type Step,
} from './diff';
import {
	emptySnapshot,
	parseSnapshot,
	type Snapshot,
	serializeSnapshot,
	snapshotOf,
} from './snapshot';

export const SNAPSHOT_FILE = 'snapshot.json';

/** Imports a schema module and returns its exports (tables and relation sets). */
export async function loadSchema(modulePath: string): Promise<SchemaObject> {
	const mod = (await import(resolve(modulePath))) as SchemaObject;
	if (nameTables(mod).entries().length === 0)
		throw new UsageError(`No table exported by ${modulePath}.`);
	return mod;
}

export async function readSnapshot(dir: string): Promise<Snapshot> {
	try {
		return parseSnapshot(await readFile(join(dir, SNAPSHOT_FILE), 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT')
			return emptySnapshot;
		throw error;
	}
}

export interface GenerateOptions extends DiffOptions {
	readonly schema: SchemaObject;
	readonly out: string;
	readonly name?: string;
	readonly allowDestructive?: boolean;
	/** The clock, for the file name. */
	readonly now?: Date;
}

export interface GenerateResult {
	readonly steps: readonly Step[];
	/** The written file; absent when the schema matches the snapshot. */
	readonly file: string | undefined;
}

const stamp = (d: Date): string =>
	d
		.toISOString()
		.replace(/\.\d+Z$/, '')
		.replace(/[-:T]/g, '');

const slug = (name: string): string =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '') || 'migration';

/** Writes `<out>/<YYYYMMDDHHmmss>_<name>.sql` and the updated snapshot. */
export async function generateMigration(
	options: GenerateOptions,
): Promise<GenerateResult> {
	const prev = await readSnapshot(options.out);
	const next = snapshotOf(options.schema);
	const steps = diffSnapshots(prev, next, options);
	if (steps.length === 0) return { steps, file: undefined };
	await mkdir(options.out, { recursive: true });
	const file = join(
		options.out,
		`${stamp(options.now ?? new Date())}_${slug(options.name ?? 'migration')}.sql`,
	);
	await writeFile(file, renderSteps(steps, options.allowDestructive), {
		flag: 'wx',
	});
	await writeFile(join(options.out, SNAPSHOT_FILE), serializeSnapshot(next));
	return { steps, file };
}

export interface CheckResult {
	readonly drift: boolean;
	readonly steps: readonly Step[];
}

/** Compares the schema with the last snapshot: drift means a migration is missing. */
export async function checkMigrations(options: {
	readonly schema: SchemaObject;
	readonly out: string;
}): Promise<CheckResult> {
	const prev = await readSnapshot(options.out);
	const steps = diffSnapshots(prev, snapshotOf(options.schema));
	return { drift: steps.length > 0, steps };
}
