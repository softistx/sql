import { describe, expect, test } from 'bun:test';
import { type PublishDeps, publishPackage } from './publish-package';

const pkg = {
	name: '@softistx/sql',
	version: '1.0.0',
	dir: '/tmp',
	deps: new Set<string>(),
};

function answering(output: string): PublishDeps {
	return {
		isPublished: async () => false,
		missingEntryPoints: async () => [],
		publishTo: async () => ({ ok: false, output }),
		sleep: async () => {},
		log: () => {},
		error: () => {},
	};
}

describe('publishPackage, a version npmjs already has', () => {
	test.each([
		'403 Forbidden - You cannot publish over the previously published versions: 1.0.0.',
		'E409 Conflict - Cannot publish over previously staged version 1.0.0',
	])('is a skip with no tag: %s', async (output) => {
		expect(await publishPackage(pkg, answering(output))).toEqual({
			failed: false,
			published: false,
			tag: undefined,
		});
	});

	test('a 403 for a missing right is a failure', async () => {
		const output =
			'403 Forbidden - You do not have permission to publish "@softistx/sql".';
		expect((await publishPackage(pkg, answering(output))).failed).toBe(true);
	});
});
