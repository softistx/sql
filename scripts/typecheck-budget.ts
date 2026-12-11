/**
 * Fails when `bun check` takes longer than the budget in a package. A type that
 * falls off the compiler's cliff (an over-deep conditional, TS2589) turns a
 * 50 ms check into 10 s without any error, and nothing else would notice.
 *
 * Usage: bun run scripts/typecheck-budget.ts [package-dir] (default packages/sql)
 * The budget is TYPECHECK_BUDGET_MS, 2000 by default.
 */

import { resolve } from 'node:path';
import { $ } from 'bun';

const dir = resolve(process.argv[2] ?? 'packages/sql');
const budget = Number(process.env['TYPECHECK_BUDGET_MS'] ?? 2000);

const start = performance.now();
const result = await $`bun check`.cwd(dir).nothrow().quiet();
const elapsed = Math.round(performance.now() - start);

if (result.exitCode !== 0) {
	process.stdout.write(result.stdout);
	process.stderr.write(result.stderr);
	process.exit(result.exitCode);
}
console.log(`bun check in ${dir}: ${elapsed} ms (budget ${budget} ms)`);
if (elapsed > budget) {
	console.error(
		`Type check budget exceeded: ${elapsed} ms > ${budget} ms. A type change probably fell off the compiler's cliff.`,
	);
	process.exit(1);
}
