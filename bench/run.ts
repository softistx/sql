/**
 * `bun run bench`: measures @softistx/sql against raw Bun.SQL and drizzle-orm
 * (bun-sql driver) on one schema and one data set, against the compose
 * PostgreSQL (`bun run db:up`). Local only, never in CI; see docs/performance.md.
 *
 *   bun run bench                 every scenario
 *   bun run bench --only=3a,6     some scenarios, by id
 *   bun run bench --quick         short runs, to check the harness
 *   bun run bench --json=out.json also write the numbers as JSON
 */
import { databaseReachable } from '@softistx/sql/testing';
import { measure } from 'mitata';
import { type Context, openContext } from './context';
import { afterSeed, type Scenario, scenarios, type Variant } from './scenarios';

const args = new Map(
	process.argv.slice(2).map((a) => {
		const [k, v] = a.replace(/^--/, '').split('=');
		return [k as string, v ?? 'true'] as const;
	}),
);
const quick = args.has('quick');
const only = args.get('only')?.split(',');
const WARMUP = quick ? 20 : 300;
/** Wall time spent measuring one variant, in ns (mitata's `min_cpu_time`). */
const BUDGET = (quick ? 0.3 : 2) * 1e9;

interface Result {
	scenario: string;
	title: string;
	variant: Variant;
	opsPerSecond: number;
	p50: number;
	p99: number;
	samples: number;
}

async function measureVariant(
	scenario: Scenario,
	variant: Variant,
	ctx: Context,
): Promise<Result | undefined> {
	if (!scenario.offline) {
		await ctx.reset();
		await scenario.seed?.(ctx);
		await afterSeed(ctx);
		await ctx.admin.unsafe('analyze');
	}
	const op = scenario.variants(ctx)[variant];
	if (op === undefined) return undefined;
	for (let i = 0; i < WARMUP; i++) await op();
	const stats = await measure(async () => op(), {
		min_cpu_time: scenario.offline ? BUDGET / 4 : BUDGET,
		min_samples: quick ? 20 : 200,
	});
	return {
		scenario: scenario.id,
		title: scenario.title,
		variant,
		opsPerSecond: 1e9 / stats.avg,
		p50: stats.p50,
		p99: stats.p99,
		samples: stats.samples.length,
	};
}

const fmtTime = (ns: number): string =>
	ns >= 1e6
		? `${(ns / 1e6).toFixed(2)} ms`
		: ns >= 1e3
			? `${(ns / 1e3).toFixed(1)} µs`
			: `${ns.toFixed(0)} ns`;
const fmtOps = (ops: number): string =>
	ops >= 1000 ? Math.round(ops).toLocaleString('en-US') : ops.toFixed(1);

function table(results: Result[]): string {
	const lines = [
		'| Scenario | Variant | ops/s | p50 | p99 | vs raw (p50) |',
		'| --- | --- | ---: | ---: | ---: | ---: |',
	];
	const titles = new Set<string>();
	for (const r of results) {
		const raw = results.find(
			(x) => x.scenario === r.scenario && x.variant === 'raw',
		);
		const overhead =
			r.variant === 'raw'
				? 'floor'
				: raw === undefined
					? 'n/a'
					: `${((r.p50 / raw.p50 - 1) * 100).toFixed(0)} %`;
		const title = titles.has(r.scenario) ? '' : `${r.scenario}. ${r.title}`;
		titles.add(r.scenario);
		lines.push(
			`| ${title} | ${r.variant} | ${fmtOps(r.opsPerSecond)} | ${fmtTime(r.p50)} | ${fmtTime(r.p99)} | ${overhead} |`,
		);
	}
	return lines.join('\n');
}

if (!(await databaseReachable())) {
	console.error('No PostgreSQL to measure against: run `bun run db:up` first.');
	process.exit(1);
}

const ctx = await openContext();
const results: Result[] = [];
try {
	const selected = scenarios.filter(
		(s) => only === undefined || only.includes(s.id),
	);
	for (const scenario of selected) {
		for (const variant of ['raw', 'sql', 'drizzle'] as const) {
			const result = await measureVariant(scenario, variant, ctx);
			if (result === undefined) continue;
			results.push(result);
			console.error(
				`${scenario.id} ${variant.padEnd(7)} ${fmtOps(result.opsPerSecond).padStart(9)} ops/s  p50 ${fmtTime(result.p50)}`,
			);
		}
	}
} finally {
	await ctx.close();
}

console.log(`\n${table(results)}\n`);
const json = args.get('json');
if (json !== undefined)
	await Bun.write(json, JSON.stringify(results, null, '\t'));
