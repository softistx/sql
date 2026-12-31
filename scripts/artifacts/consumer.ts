import { existsSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { type Emitted, installedTsc, NODENEXT, TSCONFIG, type Tsc } from './emit';
import type { Pkg } from './packages';

/**
 * Where a package keeps a consumer's code: it uses the public API and asserts
 * the types it infers, so a declaration that degrades to `any` fails.
 */
export const CONSUMER = join('test', 'consumer');

/** A diagnostic's first line: `file(line,col): error TSxxxx: message`. */
const DIAGNOSTIC = /^(?:(.+?)\(\d+,\d+\): )?error TS\d+: /;

/**
 * The diagnostics that are this repository's: in one of its installed
 * packages, in the consumer's own files, or in no file at all (a broken
 * option). The rest are a dependency's, which `skipLibCheck: false` reads too.
 */
export function diagnosticsOf(
	output: string,
	names: readonly string[],
): { ours: string[]; others: string[] } {
	const ours: string[] = [];
	const others: string[] = [];
	for (const line of output.split('\n')) {
		const found = DIAGNOSTIC.exec(line);
		if (!found) continue;
		const file = found[1];
		const at = file?.lastIndexOf('node_modules/') ?? -1;
		const mine =
			file === undefined ||
			at === -1 ||
			names.some((name) =>
				file.slice(at).startsWith(`node_modules/${name}/`),
			);
		(mine ? ours : others).push(line);
	}
	return { ours, others };
}

/** One import of every subpath, each kept so that nothing is elided. */
export function probeSource(subpaths: readonly string[]): string {
	const imports = subpaths.map(
		(s, i) => `import * as m${i} from ${JSON.stringify(s)};`,
	);
	const names = subpaths.map((_, i) => `m${i}`).join(', ');
	return `${imports.join('\n')}\nexport const all = [${names}];\n`;
}

/** The fixtures' settings, checking declarations instead of emitting them. */
export function consumerConfig(base: typeof TSCONFIG): object {
	const { declaration, emitDeclarationOnly, outDir, ...options } =
		base.compilerOptions;
	return {
		compilerOptions: { ...options, noEmit: true, skipLibCheck: false },
		include: ['**/*.ts'],
	};
}

/**
 * Type-checks a consumer of every declared subpath, and each package's
 * `test/consumer/`, against the installed tarballs with `skipLibCheck: false`,
 * under `nodenext` then `bundler`; false if an error is ours.
 */
export async function consumerTypechecks(
	workdir: string,
	packages: readonly Pick<Pkg, 'name' | 'dir' | 'subpaths'>[],
	tsc: Tsc = installedTsc(workdir),
): Promise<boolean> {
	const subpaths = packages.flatMap((p) => p.subpaths);
	const names = packages.map((p) => p.name);
	console.log(
		`\nType-checking a consumer of ${subpaths.length} subpaths, skipLibCheck off…\n`,
	);
	const dir = join(workdir, 'consumer');
	await mkdir(dir, { recursive: true });
	await Bun.write(join(dir, 'package.json'), '{ "type": "module" }');
	await Bun.write(join(dir, 'index.ts'), probeSource(subpaths));
	for (const pkg of packages) {
		const own = join(pkg.dir, CONSUMER);
		if (!existsSync(own)) continue;
		await cp(own, join(dir, pkg.name.replace('/', '__')), { recursive: true });
	}
	let broken = false;
	for (const [resolution, base] of [
		['nodenext', NODENEXT],
		['bundler', TSCONFIG],
	] as const) {
		await Bun.write(
			join(dir, 'tsconfig.json'),
			JSON.stringify(consumerConfig(base)),
		);
		const answer: Emitted = await tsc(dir);
		const { ours, others } = diagnosticsOf(answer.output, names);
		// A tsc that failed and printed no diagnostic never counts as a pass.
		const silent = answer.exitCode !== 0 && ours.length + others.length === 0;
		const ok = ours.length === 0 && !silent;
		if (!ok) broken = true;
		console.log(
			`  ${ok ? 'ok  ' : 'FAIL'}    ${resolution.padEnd(10)}` +
				`${ours.length} error(s) of ours, ${others.length} of dependencies`,
		);
		for (const line of silent ? [answer.output.trim()] : ours.slice(0, 20)) {
			console.log(`            ${line}`);
		}
	}
	if (broken) {
		console.error(
			'\nOur declarations do not type-check in a consumer. A TS2834 or TS2305\n' +
				'under nodenext is a relative import with no extension. See AGENTS.md.',
		);
	}
	return !broken;
}
