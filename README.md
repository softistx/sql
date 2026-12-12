# @softistx/sql

A Bun-native, type-safe ORM for PostgreSQL, built on `Bun.SQL`. The schema is TypeScript, types are inferred, nothing is generated.

```sh
bun add @softistx/sql
```

The package, its quick start and its guides are in [packages/sql](packages/sql/README.md):

- schema, queries, relations and repositories with tenant scope and row-level security;
- reviewed SQL migrations, a transactional outbox, an ephemeral database per test file.

See [performance](docs/performance.md) for the benchmark against raw `Bun.SQL` and drizzle, the [roadmap](docs/roadmap.md) for what is shipped and what comes next, and [AGENTS.md](AGENTS.md) for the design decisions and house rules.

## Development

```sh
bun install
bun run lint
bun run typecheck   # bun check, and the snippets of the docs
bun run build
bun run test
bun run bench       # local only, against `bun run db:up`
```

## License

MIT
