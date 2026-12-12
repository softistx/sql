import { createDb, type Db } from '@softistx/sql';
import { schemaDdl, testUrl } from '@softistx/sql/testing';
import { SQL } from 'bun';
import { drizzle } from 'drizzle-orm/bun-sql';
import * as schema from './schema';
import {
	dDocs,
	dItems,
	dNotes,
	dProjectRelations,
	dProjects,
	dTaskRelations,
	dTasks,
} from './schema';

export const DATABASE = 'softistx_sql_bench';
export const APP_ROLE = 'bench_app';
/** The tenant of the `notes` scenario. */
export const TENANT = '00000000-0000-4000-8000-0000000000aa';

export type BenchDb = Db<typeof schema>;
const drizzleSchema = {
	projects: dProjects,
	tasks: dTasks,
	dProjectRelations,
	dTaskRelations,
	dItems,
	dDocs,
	dNotes,
};
export type DrizzleDb = ReturnType<typeof makeDrizzle>;

function makeDrizzle(client: SQL) {
	return drizzle({ client, schema: drizzleSchema });
}

function urlFor(database: string, user?: string): string {
	const u = new URL(testUrl);
	u.pathname = `/${database}`;
	if (user !== undefined) {
		u.username = user;
		u.password = user;
	}
	return u.toString();
}

/** Everything a scenario needs: one connection per variant, all as the same non-superuser role. */
export interface Context {
	/** The superuser: seeds and resets the data, never measured. */
	readonly admin: SQL;
	/** Raw `Bun.SQL`, the floor. */
	readonly raw: SQL;
	readonly db: BenchDb;
	/** Same as `db` but with row validation on (the default outside production). */
	readonly validatedDb: BenchDb;
	readonly drizzle: DrizzleDb;
	reset(): Promise<void>;
	close(): Promise<void>;
}

/** Creates the bench database, its schema and the application role, and opens the connections. */
export async function openContext(max = 4): Promise<Context> {
	const server = new SQL({ url: testUrl, max: 1 });
	await server.unsafe(`drop database if exists ${DATABASE} with (force)`);
	await server.unsafe(`create database ${DATABASE}`);
	await server.unsafe(
		`do $$ begin if not exists (select from pg_roles where rolname = '${APP_ROLE}') then create role ${APP_ROLE} login password '${APP_ROLE}'; end if; end $$`,
	);
	await server.close();

	const admin = new SQL({ url: urlFor(DATABASE), max: 1 });
	await admin.unsafe(schemaDdl(schema));
	// @softistx/sql generates ids in the client; raw SQL and drizzle (which has
	// no server-side id of its own here) use the database's.
	for (const t of ['items', 'projects', 'tasks', 'docs', 'notes'])
		await admin.unsafe(
			`alter table ${t} alter column id set default gen_random_uuid()`,
		);
	await admin.unsafe(`grant all on all tables in schema public to ${APP_ROLE}`);

	const appUrl = urlFor(DATABASE, APP_ROLE);
	const raw = new SQL({ url: appUrl, max });
	const drizzleClient = new SQL({ url: appUrl, max });
	const db = createDb({ url: appUrl, schema, max, validate: false });
	const validatedDb = createDb({ url: appUrl, schema, max, validate: true });

	return {
		admin,
		raw,
		db,
		validatedDb,
		drizzle: makeDrizzle(drizzleClient),
		reset: async () => {
			await admin.unsafe(
				'truncate table items, projects, tasks, docs, notes restart identity cascade',
			);
		},
		close: async () => {
			await Promise.all([
				db.close(),
				validatedDb.close(),
				raw.close(),
				drizzleClient.close(),
			]);
			await admin.close();
			const cleanup = new SQL({ url: testUrl, max: 1 });
			await cleanup.unsafe(`drop database if exists ${DATABASE} with (force)`);
			await cleanup.close();
		},
	};
}
