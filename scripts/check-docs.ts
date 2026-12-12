#!/usr/bin/env bun
/**
 * `bun run check:docs`: type-checks every ```ts block of the package's README
 * and guides against the real source, so a snippet cannot drift from the API.
 *
 * Each block becomes its own module in `packages/sql/_docs_check/` (removed
 * afterwards). `@softistx/sql*` resolves to `src` through the package's
 * tsconfig paths.
 *
 * The README stands alone: its first block that declares tables (`table(`)
 * becomes the `./schema` module of its other blocks, and no prelude applies,
 * so a name the README forgot to declare fails.
 *
 * The guides map `./schema` to `examples/orders/schema.ts` and share a small
 * prelude of the names a reader obviously has: `db` and `tx` (an open database
 * and transaction over the example schema) and the example tables. A block
 * that declares the same name shadows it. A fence written ```ts no-check is
 * skipped.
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
const README_DIR = join(WORK, 'readme');
const GUIDES_DIR = join(WORK, 'guides');

// The README gets no prelude. For the guides: `db` and `tx` are an open
// database and transaction, the tables are the example schema's, and the plain
// values are what a request handler holds (ids, an email, a validated `input` and a
// `profile`).
const PRELUDE = `import type { Db, Insert, Tx } from '@softistx/sql';
import type * as schema from '../../examples/orders/schema';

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

const tsconfig = (dir: string) => ({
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
	include: [`_docs_check/${dir}/**/*.ts`],
});

const markdown = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true })
		.filter((e) => e.isFile() && e.name.endsWith('.md'))
		.map((e) => join(dir, e.name));

const README = join(PKG, 'README.md');
const files = [README, ...markdown(join(PKG, 'docs'))];
const FENCE = /^```ts(?: ([^\n]*))?\n([\s\S]*?)^```$/gm;

mkdirSync(README_DIR, { recursive: true });
mkdirSync(GUIDES_DIR, { recursive: true });
writeFileSync(join(GUIDES_DIR, 'prelude.d.ts'), PRELUDE);
const origin = new Map<string, string>();
let count = 0;

async function typecheck(dir: string): Promise<boolean> {
	const config = `tsconfig.docs.${dir}.json`;
	writeFileSync(join(PKG, config), JSON.stringify(tsconfig(dir), null, '\t'));
	const result = await $`bun check -p ${config}`.cwd(PKG).nothrow().quiet();
	const out = `${result.stdout}${result.stderr}`;
	if (result.exitCode === 0) return true;
	console.error(
		out.replace(
			/_docs_check\/(?:readme|guides)\/([^\s(:]+\.ts)/g,
			(m, f: string) => origin.get(`${dir}/${f}`) ?? m,
		),
	);
	return false;
}

try {
	for (const file of files) {
		const text = readFileSync(file, 'utf8');
		const isReadme = file === README;
		const dir = isReadme ? 'readme' : 'guides';
		const target = isReadme ? README_DIR : GUIDES_DIR;
		// The README's own schema block (the first that declares tables) is the
		// `./schema` module of its other blocks.
		const blocks = [...text.matchAll(FENCE)];
		const schemaBlock = isReadme
			? blocks.find((m) => /\btable\(/.test(m[2] ?? ''))
			: undefined;
		if (isReadme) {
			if (!schemaBlock) throw new Error('README.md: no schema block.');
			writeFileSync(join(target, 'schema.ts'), schemaBlock[2] ?? '');
		}
		let n = 0;
		for (const match of blocks) {
			n++;
			if (match[1]?.includes('no-check')) continue;
			if (match === schemaBlock) {
				count++;
				continue;
			}
			const line = text.slice(0, match.index).split('\n').length + 1;
			let code = match[2] ?? '';
			if (!isReadme) {
				code = code.replace(
					/from '\.\/schema'/g,
					"from '../../examples/orders/schema'",
				);
			}
			if (!/^\s*(import|export)\s/m.test(code)) code += '\nexport {};\n';
			const name = `${relative(PKG, file).replace(/[^a-z0-9]+/gi, '_')}_${n}.ts`;
			writeFileSync(join(target, name), code);
			origin.set(`${dir}/${name}`, `${relative(ROOT, file)}:${line}`);
			count++;
		}
	}
	const readmeOk = await typecheck('readme');
	const guidesOk = await typecheck('guides');
	if (readmeOk && guidesOk) {
		console.log(
			`check:docs: ${count} snippets compile (${files.length} files).`,
		);
	} else {
		console.error(`check:docs: a snippet does not compile (${count} checked).`);
		process.exitCode = 1;
	}
} finally {
	rmSync(WORK, { recursive: true, force: true });
	rmSync(join(PKG, 'tsconfig.docs.readme.json'), { force: true });
	rmSync(join(PKG, 'tsconfig.docs.guides.json'), { force: true });
}
