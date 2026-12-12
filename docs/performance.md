# Performance

How much `@softistx/sql` costs over raw `Bun.SQL`, measured by the benchmark suite in [`bench/`](../bench). Each scenario runs three ways on the same schema and data: raw `Bun.SQL` (the floor), `@softistx/sql`, and drizzle-orm on its bun-sql driver (a reference point, not a target).

The suite lives in the repository and is never published. It runs against a local PostgreSQL, never in CI.

## Results

Latest full run. **Read the numbers as relative, not absolute**: they are a single laptop and a PostgreSQL limited to 1 CPU, and two full runs in a row differ by about 5 points of overhead on most rows (and up to about 10 on the noisiest). A difference of a few percent, or a negative one, is noise.



`vs raw` is the p50 of the variant over the p50 of raw `Bun.SQL`, minus 1. The builder rows (1a, 1b) have no raw counterpart: raw SQL has nothing to build, so they compare `@softistx/sql` with drizzle only.

### Reading the simple scenarios

The target is under 15 % over raw for the simple scenarios (insert one, select by primary key, update with a version).

- **Insert one** (2a): within the target.
- **Select by primary key** (3a) and **list** (3b): within the target.
- **Update with an optimistic version** (6) is within the target: about 7 % over raw (179 µs against 167 µs; drizzle 188 µs). The repository's `update` on a table without a tenant is one statement, with no `begin` and `commit`, so it costs the same round trip as raw SQL. It was about 2x raw (395 µs against 182 µs) while it ran in a transaction of its own. A tenant-scoped repository still runs in a transaction, because `set_config` is local to one, so its writes keep the two extra round trips.
- **Row validation** (3c) is the non-production default. The table above runs with it off (`NODE_ENV=production`), as an application does in production. With it on, a select by primary key costs about 19 % more.
- **Relations** (4a): `with` in one statement is about 17 % over a hand-written `jsonb_agg` statement, the cost of decoding the tree into typed rows. It is one statement, against one per level for a hand-written loop.

## The machine

- Apple M5 Pro, 18 cores, a shared laptop: other work ran beside the suite, which is why the figures carry the margin above.
- Bun 1.4.5.
- PostgreSQL 17.12 (`postgres:17-alpine`) in the compose container `softistx-sql-test`, **limited to 1 CPU and 512 MB** (`compose.yaml`), on `localhost`. The database, not the driver, is the bottleneck on every row: a round trip is about 100 µs.
- Every variant connects as the same non-superuser role, with a pool of 4, so row-level security applies to scenario 7.
- `NODE_ENV=production`: row validation off for `@softistx/sql`.
- The suite runs `@softistx/sql` from source (`packages/sql/src`), not from the built package.

## What each scenario does

| Id | Operation |
| --- | --- |
| 1a, 1b | `toSQL()` only: a select with a where, an order and a limit; a `find` with a relation. No database. |
| 2a, 2b | Insert one row returning it; insert 100 rows in one statement. |
| 3a, 3b, 3c | Select by primary key (1000 rows, cycling through the ids); 50 rows with `where`, `orderBy` and `limit`; select by primary key with row validation on. |
| 4a, 4b | 20 parents with 10 children each: `with` (one statement; raw is a hand-written `jsonb_agg`; drizzle is its relational query), and the batch loader (raw and drizzle run two statements and group in code). |
| 5 | One cursor page of 20, after a cursor. Raw and drizzle use a keyset condition on `(name, id)` and fetch 21 rows to know whether there is a next page. |
| 6 | Update a row by primary key with an expected version (the repository's `update`; raw and drizzle write `where version = ` and `version = version + 1`). |
| 7 | A transaction with the tenant set and three statements (insert, select, update) on a table with row-level security. |
| 8a, 8b | Write and read a jsonb document of about 1 KB. Raw writes it through `::text::jsonb`, the path `@softistx/sql` uses. |

Before each variant of each scenario the tables are truncated and the data re-seeded, so every run starts from the same state. Each variant then runs 300 untimed iterations, and is measured by [mitata](https://github.com/evanwashere/mitata) for about 2 seconds (at least 200 samples). Inserts add rows while they run, which the reset removes before the next variant.

## Running it

```sh
bun run db:up      # PostgreSQL in Docker, limited to 1 CPU and 512 MB
bun run bench      # every scenario, about 3 minutes
bun run db:down    # stops it and drops its volume
```

Options go after `bench`: `--only=3a,6` runs some scenarios, `--quick` shortens the runs to check the harness, `--json=file.json` also writes the numbers. `SQL_TEST_URL` points at another server (the suite creates and drops its own database, `softistx_sql_bench`, and a role, `bench_app`).

The suite is a heavy job on a shared machine: check the load first, and run it with nothing else going on.

## How to read it

- Compare **p50** for what a call usually costs, **p99** for the bad tail, **ops/s** for throughput of one connection (it is the mean, so it includes the tail).
- Overhead is relative. On a database 100 µs away, the library's own CPU is a few microseconds (scenarios 1a and 1b): that is why most rows are within a few percent of raw. Over a network, a round trip dominates even more, so the percentages shrink; only an extra round trip, as in scenario 6, shows.
- Re-run on your own machine before quoting a number. The absolute values depend on the CPU, the PostgreSQL container and what else is running.
