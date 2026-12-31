/**
 * The build for every package in this workspace.
 *
 * Each package runs `bun run ../../build.ts` from its own directory. There is
 * one script rather than one per package because the packages differ only in
 * their entry points, which they declare themselves under `nxgt.entrypoints`.
 *
 * Both outputs come from `Bun.build`:
 *
 *   - JavaScript, with `packages: 'external'`. A library must not bundle its
 *     dependencies: a package bundling its own copy of `zod` would
 *     give an app two copies of its classes, and an `instanceof` that fails for
 *     one of them. With `splitting`, what two entry points of one package share goes
 *     to a chunk both import: without it, `@softistx/sql/migrate` would
 *     throw its own copy of an error class, which an `instanceof` against the
 *     one from `@softistx/sql` rejects.
 *   - Declarations, with `dts: true`: one `.d.ts` per source file the entry
 *     points reach, type checked first against the package's `tsconfig.json`,
 *     their relative imports given the `.js` Node needs. Bun writes no
 *     declaration maps.
 *
 * `dts: true` also writes `.aot.ts` files (experimental, for `bun compile`).
 * None ships: they are removed here, and verify:artifacts refuses a tarball
 * that holds one.
 *
 * Bun copies a hand-written `.d.ts` only when the types import it, so every
 * one is copied here too: an ambient module augmentation nothing imports
 * would otherwise never reach `dist/`, and what it declares would vanish for
 * every consumer.
 */

import { existsSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { $ } from 'bun';
import { declarationSpecifiers } from './scripts/artifacts/declarations';

const pkg = await Bun.file('package.json').json();
const name: string = pkg.name;
const entrypoints: string[] = pkg.nxgt?.entrypoints ?? ['src/index.ts'];

// Built over the last build, not after deleting it: an editor's TypeScript
// server that reads `dist/` mid-build then still finds each declaration,
// instead of caching a sibling as a package without types until it restarts.
// What this build did not write is removed at the end.
const written = new Set<string>();

async function* walk(dir: string): AsyncGenerator<string> {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) yield* walk(full);
		else yield full;
	}
}

const result = await Bun.build({
	entrypoints,
	outdir: 'dist',
	root: 'src',
	target: 'node',
	format: 'esm',
	packages: 'external',
	splitting: true,
	sourcemap: 'linked',
	dts: true,
	naming: { entry: '[dir]/[name].[ext]', chunk: 'chunks/[name]-[hash].[ext]' },
});

if (!result.success) {
	console.error(`${name}: build failed`);
	for (const log of result.logs) console.error(log);
	process.exit(1);
}

for (const output of result.outputs) {
	if (output.kind === 'aot-source') {
		await rm(output.path, { force: true });
		continue;
	}
	written.add(resolve(output.path));
}

// Copy hand-written declarations, preserving their path under src/.
let copied = 0;
for await (const file of walk('src')) {
	if (!file.endsWith('.d.ts')) continue;
	const target = join('dist', relative('src', file));
	// A `.ts` next door has the same basename, so this copy would replace
	// that module's real declarations with an ambient file. Refuse rather
	// than silently truncate the public API.
	const base = file.slice(0, -'.d.ts'.length);
	if (existsSync(`${base}.ts`) || existsSync(`${base}.tsx`)) {
		console.error(
			`${name}: ${file} collides with the declarations of ${base}. ` +
				'Rename it, or move it under src/types/.',
		);
		process.exit(1);
	}
	await $`mkdir -p ${dirname(target)}`.quiet();
	await Bun.write(target, Bun.file(file));
	written.add(resolve(target));
	copied++;
}

// A relative import without an extension fails under `nodenext`, where every
// name re-exported through it vanishes (TS2305). Read with the scanner
// verify:artifacts uses, strings and template types handled.
for (const file of written) {
	if (!file.endsWith('.d.ts')) continue;
	const extensionless = declarationSpecifiers(
		await Bun.file(file).text(),
	).filter((path) => path.startsWith('.') && !/\.[cm]?js$/.test(path));
	if (extensionless.length > 0) {
		console.error(
			`${name}: ${file} imports ${extensionless.join(', ')} without an extension`,
		);
		process.exit(1);
	}
}

// What the last build wrote and this one did not: a module since moved or
// deleted, which would otherwise ship.
let pruned = 0;
for await (const file of walk('dist')) {
	if (written.has(resolve(file))) continue;
	await rm(file);
	pruned++;
}
async function removeEmpty(dir: string): Promise<void> {
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const inner = join(dir, entry.name);
		await removeEmpty(inner);
		if ((await readdir(inner)).length === 0)
			await rm(inner, { recursive: true });
	}
}
await removeEmpty('dist');

// Every `types` the manifest points at must exist, or the package ships
// without declarations and each consumer fails with TS7016. Fail here, in the
// package that lost them, rather than in the next one to typecheck.
const typesPaths = new Set<string>();
function collectTypes(value: unknown, key?: string): void {
	if (typeof value === 'string') {
		if (key === 'types' || key === 'typings') typesPaths.add(value);
		return;
	}
	if (value === null || typeof value !== 'object') return;
	for (const [k, v] of Object.entries(value)) collectTypes(v, k);
}
collectTypes(pkg.exports);
collectTypes({ types: pkg.types, typings: pkg.typings });
const missingTypes: string[] = [];
for (const path of typesPaths) {
	if (!path.includes('*') && !(await Bun.file(path).exists())) {
		missingTypes.push(path);
	}
}
if (missingTypes.length > 0) {
	console.error(
		`${name}: the manifest's types point at ${missingTypes.join(', ')}, ` +
			'which this build did not leave in dist/.',
	);
	process.exit(1);
}

// A bin runs as a file: it keeps the `#!` line Bun.build carries over from
// its entry, and it must be executable, or `node_modules/.bin/<cmd>` fails.
const bins: Record<string, string> =
	typeof pkg.bin === 'string' ? { [name]: pkg.bin } : (pkg.bin ?? {});
for (const [command, target] of Object.entries(bins)) {
	const file = Bun.file(target);
	if (!(await file.exists()) || !(await file.text()).startsWith('#!')) {
		console.error(
			`${name}: bin ${command} points at ${target}, which is missing or has ` +
				'no #! line. Build it from an entry point that starts with one.',
		);
		process.exit(1);
	}
	await $`chmod 755 ${target}`.quiet();
}

console.log(
	`${name}: ${result.outputs.filter((o) => o.kind !== 'aot-source').length} artifact(s)` +
		(copied ? `, ${copied} hand-written declaration(s) copied` : '') +
		(pruned ? `, ${pruned} stale file(s) removed` : ''),
);
