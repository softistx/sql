import { SQL } from 'bun';
import { createDb } from '../connection/db';
import { migrate } from '../migrate/runner';
import type { SchemaShape } from '../query/identity';
import { schemaDdl } from './ddl';
import type { TestDatabasesOptions } from './harness';

/** The advisory lock serialising template builds and clones across spec files. */
const LOCK_KEY = 7_283_410_957;
export const quoteIdent = (name: string): string =>
	`"${name.replaceAll('"', '""')}"`;

export function urlFor(server: string, database: string): string {
	const u = new URL(server);
	u.pathname = `/${database}`;
	return u.toString();
}

export async function withAdmin<T>(
	server: string,
	fn: (sql: SQL) => Promise<T>,
): Promise<T> {
	// One session: the advisory lock belongs to it.
	const sql = new SQL({ url: server, max: 1, adapter: 'postgres' });
	try {
		await sql.unsafe('select pg_advisory_lock($1::bigint)', [LOCK_KEY]);
		try {
			return await fn(sql);
		} finally {
			await sql
				.unsafe('select pg_advisory_unlock($1::bigint)', [LOCK_KEY])
				.catch(() => undefined);
		}
	} finally {
		await sql.close();
	}
}

const exists = async (sql: SQL, name: string): Promise<boolean> =>
	(
		(await sql.unsafe('select 1 from pg_database where datname = $1', [
			name,
		])) as unknown[]
	).length > 0;

/** Builds the template database when it is missing; call it inside `withAdmin`. */
export async function buildTemplate<S extends SchemaShape>(
	sql: SQL,
	server: string,
	template: string,
	options: TestDatabasesOptions<S>,
): Promise<void> {
	if (await exists(sql, template)) return;
	// Built under another name, renamed at the end: a crashed build never leaves a half template.
	const draft = `${template}_build`;
	await sql.unsafe(`drop database if exists ${quoteIdent(draft)} with (force)`);
	await sql.unsafe(`create database ${quoteIdent(draft)}`);
	const draftUrl = urlFor(server, draft);
	try {
		if (options.migrations !== undefined)
			await migrate({ url: draftUrl, dir: options.migrations });
		const db = createDb({
			url: draftUrl,
			max: 1,
			schema: options.schema ?? ({} as S),
		});
		try {
			if (options.schema !== undefined)
				await db.query(schemaDdl(options.schema));
			await options.setup?.(db);
		} finally {
			await db.close();
		}
		await sql.unsafe(
			`alter database ${quoteIdent(draft)} rename to ${quoteIdent(template)}`,
		);
	} catch (error) {
		await sql
			.unsafe(`drop database if exists ${quoteIdent(draft)} with (force)`)
			.catch(() => undefined);
		throw error;
	}
}
