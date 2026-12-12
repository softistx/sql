import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { SQL } from 'bun';
import { makeTx, run } from '../connection/transaction';
import type { Tx } from '../connection/types';
import { MigrationError, UsageError } from '../errors';
import { nameTables } from '../schema';

/** The advisory lock key every runner of this package takes. */
export const MIGRATION_LOCK_KEY = 7_283_410_956;

const FILE = /^(\d{14})_(.+)\.(sql|ts)$/;

export interface MigrationFile {
	readonly id: string;
	readonly name: string;
	readonly kind: 'sql' | 'ts';
	readonly path: string;
	readonly checksum: string;
}

export interface AppliedMigration {
	readonly id: string;
	readonly name: string;
	readonly durationMs: number;
}

export interface MigrateOptions {
	readonly url: string;
	readonly dir: string;
	readonly lockKey?: number;
	readonly log?: (message: string) => void;
}

export interface MigrateResult {
	readonly applied: readonly AppliedMigration[];
	readonly skipped: number;
}

const sha256 = (text: string): string =>
	createHash('sha256').update(text).digest('hex');

/** The migration files of a directory, in timestamp order. */
export async function listMigrations(dir: string): Promise<MigrationFile[]> {
	const names = (await readdir(dir)).filter((n) => FILE.test(n)).sort();
	const seen = new Map<string, string>();
	for (const file of names) {
		const id = FILE.exec(file)?.[1] ?? '';
		const other = seen.get(id);
		if (other !== undefined)
			throw new MigrationError(
				'duplicate-id',
				`Migrations ${other} and ${file} share the id ${id}: give one a new timestamp.`,
			);
		seen.set(id, file);
	}
	return Promise.all(
		names.map(async (file) => {
			const [, id = '', name = '', kind = 'sql'] = FILE.exec(file) ?? [];
			const path = resolve(join(dir, file));
			return {
				id,
				name,
				kind: kind as 'sql' | 'ts',
				path,
				checksum: sha256(await readFile(path, 'utf8')),
			};
		}),
	);
}

interface MigrationModule {
	readonly up?: (tx: Tx) => Promise<void>;
}

/**
 * Applies the pending migrations once, in order, under a session advisory lock
 * so concurrent runners are serialised. Each file runs in its own transaction.
 * An applied file whose content changed is refused: migrations are append-only.
 */
export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
	const log = options.log ?? (() => undefined);
	const files = await listMigrations(options.dir);
	// One connection: a session lock belongs to it, and so do the file transactions.
	const sql = new SQL({ url: options.url, max: 1, adapter: 'postgres' });
	try {
		await run(sql, 'select pg_advisory_lock($1::bigint)', [
			options.lockKey ?? MIGRATION_LOCK_KEY,
		]);
		try {
			return await apply(sql, files, log);
		} finally {
			await run(sql, 'select pg_advisory_unlock($1::bigint)', [
				options.lockKey ?? MIGRATION_LOCK_KEY,
			]).catch(() => undefined);
		}
	} finally {
		await sql.close();
	}
}

async function apply(
	sql: SQL,
	files: readonly MigrationFile[],
	log: (message: string) => void,
): Promise<MigrateResult> {
	await run(
		sql,
		`create table if not exists _sql_migrations (
			id text primary key,
			name text not null,
			checksum text not null,
			applied_at timestamptz not null default now(),
			duration_ms integer not null
		)`,
	);
	const rows = await run<{ id: string; checksum: string }>(
		sql,
		'select id, checksum from _sql_migrations order by id',
	);
	const done = new Map(rows.map((r) => [r.id, r.checksum]));
	for (const [id, checksum] of done) {
		const file = files.find((f) => f.id === id);
		if (file === undefined)
			throw new MigrationError(
				'missing-file',
				`Migration ${id} is applied but its file is missing.`,
			);
		if (file.checksum !== checksum)
			throw new MigrationError(
				'checksum-mismatch',
				`Migration ${id}_${file.name} was edited after it was applied. Migrations are append-only: add a new one.`,
			);
	}
	const lastApplied = [...done.keys()].pop() ?? '';
	const pending = files.filter((f) => !done.has(f.id));
	const late = pending.find((f) => f.id < lastApplied);
	if (late !== undefined)
		throw new MigrationError(
			'out-of-order',
			`Migration ${late.id}_${late.name} is older than the last applied one (${lastApplied}).`,
		);
	const applied: AppliedMigration[] = [];
	for (const file of pending) {
		const started = performance.now();
		try {
			await sql.begin(async (raw) => {
				if (file.kind === 'sql') {
					await run(raw, await readFile(file.path, 'utf8'));
				} else {
					const mod = (await import(file.path)) as MigrationModule;
					if (typeof mod.up !== 'function')
						throw new UsageError(`${file.path} does not export up(tx).`);
					await mod.up(makeTx(raw, { names: nameTables({}) }));
				}
				await run(
					raw,
					'insert into _sql_migrations (id, name, checksum, duration_ms) values ($1, $2, $3, $4)',
					[
						file.id,
						file.name,
						file.checksum,
						Math.round(performance.now() - started),
					],
				);
			});
		} catch (error) {
			throw new MigrationError(
				'migration-failed',
				`Migration ${file.id}_${file.name} failed and was rolled back: ${(error as Error).message}`,
				error,
			);
		}
		const durationMs = Math.round(performance.now() - started);
		log(`applied ${file.id}_${file.name} (${durationMs} ms)`);
		applied.push({ id: file.id, name: file.name, durationMs });
	}
	return { applied, skipped: files.length - pending.length };
}
