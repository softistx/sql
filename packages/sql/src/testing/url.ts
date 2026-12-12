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
	// In CI a database suite never skips: a missing or unreachable database is
	// a failure, not a green run that tested nothing.
	if (process.env['CI'] && !process.env['SQL_TEST_URL']) {
		throw new Error(
			`${label}: CI is set but SQL_TEST_URL is not; the database specs would skip.`,
		);
	}
	const reachable = await databaseReachable(url);
	if (!reachable && process.env['CI']) {
		throw new Error(
			`${label}: no PostgreSQL at ${url.replace(/:[^:@/]*@/, ':***@')} in CI; database specs do not skip there.`,
		);
	}
	if (!reachable) {
		console.warn(
			`[skip] ${label}: no PostgreSQL at ${url.replace(/:[^:@/]*@/, ':***@')}. Run \`bun run db:up\` or set SQL_TEST_URL.`,
		);
	}
	return reachable;
}
