import { afterAll, beforeAll } from 'bun:test';
import { UsageError } from '../errors';
import type { SchemaShape } from '../query/identity';
import type { TestDatabases, TestDb } from './harness';

/** Registers `beforeAll`/`afterAll` that give a spec file its own database. */
export function registerTestDb<S extends SchemaShape>(
	available: boolean,
	create: TestDatabases<S>['create'],
): TestDb<S> {
	let current: Awaited<ReturnType<TestDatabases<S>['create']>> | undefined;
	if (available) {
		beforeAll(async () => {
			current = await create();
		});
		afterAll(async () => {
			await current?.drop();
			current = undefined;
		});
	}
	const get = (): Awaited<ReturnType<TestDatabases<S>['create']>> => {
		if (current === undefined)
			throw new UsageError(
				available
					? 'useTestDb(): the database exists only inside the tests.'
					: 'useTestDb(): no PostgreSQL is reachable; guard the suite with `describe.skipIf(!dbs.available)`.',
			);
		return current;
	};
	return {
		get db() {
			return get().db;
		},
		get name() {
			return get().name;
		},
		get url() {
			return get().url;
		},
	};
}
