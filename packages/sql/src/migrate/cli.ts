#!/usr/bin/env bun
import { parseArgs } from 'node:util';
import { UsageError } from '../errors';
import { parseRename } from './diff';
import { checkMigrations, generateMigration, loadSchema } from './generate';
import { migrate } from './runner';

const usage = `softistx-sql <command> [options]

Commands
  migrate:generate --schema <module> --out <dir> [--name x] [--rename table.old=new] [--allow-destructive]
  migrate:check    --schema <module> --out <dir>
  migrate:run      --url <postgres-url> --dir <dir>   (the URL defaults to $DATABASE_URL)
`;

export async function main(argv: readonly string[]): Promise<number> {
	const [command, ...rest] = argv;
	if (command === undefined || command === '--help' || command === '-h') {
		console.log(usage);
		return 0;
	}
	const { values } = parseArgs({
		args: [...rest],
		options: {
			schema: { type: 'string' },
			out: { type: 'string' },
			dir: { type: 'string' },
			name: { type: 'string' },
			url: { type: 'string' },
			rename: { type: 'string', multiple: true },
			'allow-destructive': { type: 'boolean' },
			help: { type: 'boolean', short: 'h' },
		},
	});
	if (values.help) {
		console.log(usage);
		return 0;
	}
	const need = (value: string | undefined, flag: string): string => {
		if (value === undefined)
			throw new UsageError(`Missing --${flag}.\n\n${usage}`);
		return value;
	};
	if (command === 'migrate:generate') {
		const result = await generateMigration({
			schema: await loadSchema(need(values.schema, 'schema')),
			out: need(values.out, 'out'),
			...(values.name === undefined ? {} : { name: values.name }),
			renames: (values.rename ?? []).map(parseRename),
			allowDestructive: values['allow-destructive'] === true,
		});
		for (const step of result.steps)
			if (step.note !== undefined) console.log(`Detected: ${step.note}.`);
		console.log(
			result.file === undefined
				? 'No changes: the schema matches the snapshot.'
				: `Wrote ${result.file} (${result.steps.length} step(s)). Review it before committing.`,
		);
		return 0;
	}
	if (command === 'migrate:check') {
		const result = await checkMigrations({
			schema: await loadSchema(need(values.schema, 'schema')),
			out: need(values.out, 'out'),
		});
		if (!result.drift) {
			console.log('The schema matches the snapshot.');
			return 0;
		}
		console.error(
			`The schema drifted from the snapshot (${result.steps.length} step(s)). Run migrate:generate.`,
		);
		return 1;
	}
	if (command === 'migrate:run') {
		const url = values.url ?? process.env['DATABASE_URL'];
		const result = await migrate({
			url: need(url, 'url'),
			dir: need(values.dir ?? values.out, 'dir'),
			log: (m) => console.log(m),
		});
		console.log(
			`${result.applied.length} applied, ${result.skipped} already applied.`,
		);
		return 0;
	}
	console.error(`Unknown command "${command}".\n\n${usage}`);
	return 2;
}

if (import.meta.main) {
	main(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(error: unknown) => {
			console.error(error instanceof Error ? error.message : error);
			process.exit(1);
		},
	);
}
