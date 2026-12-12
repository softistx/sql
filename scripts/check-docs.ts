#!/usr/bin/env bun
/**
 * `bun run check:docs`: type-checks every ```ts block of the package's README
 * and guides against the real source, so a snippet cannot drift from the API.
 *
 * Each block becomes its own module in `packages/sql/_docs_check/` (removed
 * afterwards). `@softistx/sql*` resolves to `src` through the package's
 * tsconfig paths and `./schema` to `examples/orders/schema.ts`. A shared
 * prelude declares the ambient names the guides use without repeating them
 * (`db`, `tx`, `tenantId`, the example tables...); a block that declares the
 * same name shadows it. A fence written ```ts no-check is skipped.
 */

import {
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { $ } from 'bun';

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const PKG = join(ROOT, 'packages/sql');
const WORK = join(PKG, '_docs_check');

const PRELUDE = `import type { Db, Insert, Tx } from '@softistx/sql';
import type * as schema from '../examples/orders/schema';

declare global {
	const db: Db<typeof schema>;
	const tx: Tx<typeof schema>;
	const tenantId: string;
	const organisationId: string;
	const userId: string;
	const orderId: string;
	const id: string;
	const email: string;
	const input: Insert<typeof schema.customers>;
	const profile: Insert<typeof schema.customers>['profile'];
	const organisations: typeof schema.organisations;
	const customers: typeof schema.customers;
	const products: typeof schema.products;
	const orders: typeof schema.orders;
	const orderLines: typeof schema.orderLines;
}
`;

const TSCONFIG = {
	extends: './tsconfig.json',
	compilerOptions: {
		noEmit: true,
		declaration: false,
		declarationMap: false,
		noUnusedLocals: false,
		noUnusedParameters: false,
		noPropertyAccessFromIndexSignature: false,
		rootDirs: ['src', 'examples', '_docs_check'],
	},
	include: ['_docs_check/**/*.ts'],
};

const markdown = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true })
		.filter((e) => e.isFile() && e.name.endsWith('.md'))
		.map((e) => join(dir, e.name));

const files = [join(PKG, 'README.md'), ...markdown(join(PKG, 'docs'))];
const FENCE = /^```ts(?: ([^\n]*))?\n([\s\S]*?)^```$/gm;

mkdirSync(WORK, { recursive: true });
writeFileSync(join(WORK, 'prelude.d.ts'), PRELUDE);
const origin = new Map<string, string>();
let count = 0;
try {
	for (const file of files) {
		const text = readFileSync(file, 'utf8');
		let n = 0;
		for (const match of text.matchAll(FENCE)) {
			n++;
			if (match[1]?.includes('no-check')) continue;
			const line = text.slice(0, match.index).split('\n').length + 1;
			let code = match[2] ?? '';
			code = code.replace(
				/from '\.\/schema'/g,
				"from '../examples/orders/schema'",
			);
			if (!/^\s*(import|export)\s/m.test(code)) code += '\nexport {};\n';
			const name = `${relative(PKG, file).replace(/[^a-z0-9]+/gi, '_')}_${n}.ts`;
			writeFileSync(join(WORK, name), code);
			origin.set(name, `${relative(ROOT, file)}:${line}`);
			count++;
		}
	}
	writeFileSync(
		join(PKG, 'tsconfig.docs.json'),
		JSON.stringify(TSCONFIG, null, '\t'),
	);
	const result = await $`bun check -p tsconfig.docs.json`
		.cwd(PKG)
		.nothrow()
		.quiet();
	const out = `${result.stdout}${result.stderr}`;
	if (result.exitCode !== 0) {
		console.error(
			out.replace(
				/_docs_check\/([^\s(:]+\.ts)/g,
				(m, f: string) => origin.get(f) ?? m,
			),
		);
		console.error(`check:docs: a snippet does not compile (${count} checked).`);
		process.exitCode = 1;
	} else {
		console.log(
			`check:docs: ${count} snippets compile (${files.length} files).`,
		);
	}
} finally {
	rmSync(WORK, { recursive: true, force: true });
	rmSync(join(PKG, 'tsconfig.docs.json'), { force: true });
}
