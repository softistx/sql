import { SQL } from 'bun';

/** Test database URL: `SQL_TEST_URL`, else the one `bun run db:up` starts. */
export const testUrl =
	process.env['SQL_TEST_URL'] ??
	'postgres://postgres:postgres@localhost:54329/postgres';

/** True when the database answers. Specs skip, with a message, when it does not. */
export async function databaseReachable(
	url: string = testUrl,
): Promise<boolean> {
	const probe = new SQL({
		url,
		max: 1,
		connectionTimeout: 2,
		adapter: 'postgres',
	});
	try {
		await probe.unsafe('select 1');
		return true;
	} catch {
		return false;
	} finally {
		await probe.close().catch(() => undefined);
	}
}

/** Resolves the reachability and prints how to start the database when it is down. */
export async function requireDatabase(
	label: string,
	url: string = testUrl,
): Promise<boolean> {
	const reachable = await databaseReachable(url);
	if (!reachable) {
		console.warn(
			`[skip] ${label}: no PostgreSQL at ${url.replace(/:[^:@/]*@/, ':***@')}. Run \`bun run db:up\` or set SQL_TEST_URL.`,
		);
	}
	return reachable;
}
