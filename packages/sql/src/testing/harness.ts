import { createHash, randomBytes } from 'node:crypto';
import type { SQL } from 'bun';
import { createDb } from '../connection/db';
import type { Db } from '../connection/types';
import { listMigrations } from '../migrate/runner';
import type { SchemaShape } from '../query/identity';
import { schemaDdl } from './ddl';
import { buildTemplate, quoteIdent, urlFor, withAdmin } from './template';
import { requireDatabase, testUrl } from './url';
import { registerTestDb } from './use-test-db';

/** Bump when the way a template is built changes, so old ones are not reused. */
const HARNESS_VERSION = 1;

export interface TestDatabasesOptions<S extends SchemaShape = SchemaShape> {
	/** Server URL (any database it can connect to). Default: `testUrl`. */
	readonly url?: string;
	/** A migrations directory applied with `migrate()` to build the template. */
	readonly migrations?: string;
	/** The schema module (`import * as schema`): its snapshot DDL builds the template (applied after the migrations), and each db is typed from it. */
	readonly schema?: S;
	/** Seeds the template after the migrations and the schema; cloned into every database. */
	readonly setup?: (db: Db<S>) => Promise<void>;
	/** Pool size of each per-spec `Db`. Default 4. */
	readonly max?: number;
}

/** One database of a spec file. `db` is only readable inside the tests. */
export interface TestDb<S extends SchemaShape = SchemaShape> {
	readonly db: Db<S>;
	readonly name: string;
	readonly url: string;
}

export interface TestDatabases<S extends SchemaShape = SchemaShape> {
	/** False when the server is unreachable: the spec file should skip. */
	readonly available: boolean;
	/** The template database name (`sql_tpl_<hash>`). */
	readonly template: string;
	/** Builds the template when missing (idempotent, serialised across processes). */
	ensureTemplate(): Promise<string>;
	/** Creates a database from the template. `drop()` removes it with `WITH (FORCE)`. */
	create(): Promise<{
		db: Db<S>;
		name: string;
		url: string;
		drop(): Promise<void>;
	}>;
	/** Registers `beforeAll`/`afterAll` that give a spec file its own database. */
	useTestDb(): TestDb<S>;
}

async function fingerprint(options: {
	readonly migrations?: string | undefined;
	readonly schema?: SchemaShape | undefined;
	readonly setup?: ((...args: never[]) => unknown) | undefined;
}): Promise<string> {
	const hash = createHash('sha256').update(`v${HARNESS_VERSION}`);
	if (options.migrations !== undefined)
		for (const f of await listMigrations(options.migrations))
			hash.update(`m:${f.id}:${f.checksum}`);
	if (options.schema !== undefined)
		hash.update(`s:${schemaDdl(options.schema)}`);
	if (options.setup !== undefined) hash.update(`u:${options.setup.toString()}`);
	return hash.digest('hex').slice(0, 16);
}

/**
 * Ephemeral databases for specs: one template per migrations checksum, one
 * clone per spec file. Unreachable server: `available` is false and a message
 * says how to start one.
 */
export async function createTestDatabases<
	const S extends SchemaShape = Record<never, never>,
>(options: TestDatabasesOptions<S> = {}): Promise<TestDatabases<S>> {
	const server = options.url ?? testUrl;
	const available = await requireDatabase('test databases', server);
	const template = `sql_tpl_${await fingerprint(options)}`;
	let building: Promise<string> | undefined;

	const admin = <T>(fn: (sql: SQL) => Promise<T>): Promise<T> =>
		withAdmin(server, fn);

	const build = async (): Promise<string> => {
		await admin((sql) => buildTemplate(sql, server, template, options));
		return template;
	};

	const ensureTemplate = () => {
		building ??= build().catch((error) => {
			building = undefined;
			throw error;
		});
		return building;
	};

	const create = async () => {
		await ensureTemplate();
		const name = `sql_t_${randomBytes(6).toString('hex')}`;
		// Cloning needs the template idle: clones go one at a time.
		await admin((sql) =>
			sql
				.unsafe(
					`create database ${quoteIdent(name)} template ${quoteIdent(template)}`,
				)
				.then(() => undefined),
		);
		const url = urlFor(server, name);
		const db = createDb({
			url,
			max: options.max ?? 4,
			schema: options.schema ?? ({} as S),
		});
		const drop = async () => {
			await db.close().catch(() => undefined);
			await admin((sql) =>
				sql
					.unsafe(`drop database if exists ${quoteIdent(name)} with (force)`)
					.then(() => undefined),
			);
		};
		return { db, name, url, drop };
	};

	const useTestDb = (): TestDb<S> => registerTestDb(available, create);

	return { available, template, ensureTemplate, create, useTestDb };
}
