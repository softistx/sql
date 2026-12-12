import { and, eq, gt } from '@softistx/sql';
import {
	asc,
	and as dAnd,
	eq as dEq,
	gt as dGt,
	inArray,
	sql,
} from 'drizzle-orm';
import { type Context, TENANT } from './context';
import {
	dDocs,
	dItems,
	dNotes,
	docs,
	dProjects,
	dTasks,
	items,
	notes,
	type Payload,
	projects,
	tasks,
} from './schema';

export type Variant = 'raw' | 'sql' | 'drizzle';
/** One iteration of the measured operation. */
export type Op = () => Promise<unknown> | unknown;

export interface Scenario {
	readonly id: string;
	readonly title: string;
	/** `true` for the scenarios that never touch the database. */
	readonly offline?: boolean;
	/** Fills the tables (as the superuser) and returns what the variants need. */
	seed?(ctx: Context): Promise<void>;
	/** Builds the operation of each variant; a variant left out is not measured. */
	readonly variants: (ctx: Context) => Partial<Record<Variant, Op>>;
}

const ITEMS = 1000;
const seedItems = (ctx: Context) =>
	ctx.admin.unsafe(
		`insert into items (name, email, qty)
		 select 'item-' || lpad(i::text, 6, '0'), 'user' || i || '@example.com', i % 100
		 from generate_series(1, ${ITEMS}) i`,
	);
const itemIds = async (ctx: Context): Promise<string[]> =>
	(
		(await ctx.admin.unsafe('select id from items order by name')) as {
			id: string;
		}[]
	).map((r) => r.id);

/** Cycles through `values`, so a read never hits the same row (and the same cache line) twice in a row. */
function cycle<T>(values: readonly T[]): () => T {
	let i = 0;
	return () => values[i++ % values.length] as T;
}

function newItem(i: number) {
	return { name: `new-${i}`, email: `new${i}@example.com`, qty: i % 100 };
}

const payload = (i: number): Payload => ({
	title: `Document ${i}`,
	tags: ['alpha', 'beta', 'gamma'],
	author: { name: 'Ada Lovelace', country: 'GB' },
	blocks: Array.from({ length: 8 }, (_, b) => ({
		kind: b % 2 === 0 ? 'text' : 'quote',
		text: `Block ${b} of document ${i}, a short paragraph of body text.`,
	})),
});

// ── the seeds that several scenarios share ───────────────────────────────

let cursorRow: { name: string; id: string } | undefined;
let cursorAfter: string | undefined;

export const scenarios: Scenario[] = [
	// 1. Query building alone (no database)
	{
		id: '1a',
		title: 'Build a select (where, order by, limit), no database',
		offline: true,
		variants: ({ db, drizzle }) => ({
			sql: () =>
				db
					.select()
					.from(items)
					.where(and(gt(items.qty, 10), eq(items.email, 'a@b.c')))
					.orderBy(items.name, 'asc')
					.limit(50)
					.toSQL(),
			drizzle: () =>
				drizzle
					.select()
					.from(dItems)
					.where(dAnd(dGt(dItems.qty, 10), dEq(dItems.email, 'a@b.c')))
					.orderBy(asc(dItems.name))
					.limit(50)
					.toSQL(),
		}),
	},
	{
		id: '1b',
		title: 'Build a find with a relation, no database',
		offline: true,
		variants: ({ db, drizzle }) => ({
			sql: () =>
				db
					.find(projects, {
						where: (p) => eq(p.name, 'x'),
						with: { tasks: { limit: 10 } },
					})
					.toSQL(),
			drizzle: () =>
				drizzle.query.projects
					.findMany({
						where: dEq(dProjects.name, 'x'),
						with: { tasks: { limit: 10 } },
					})
					.toSQL(),
		}),
	},

	// 2. Inserts
	{
		id: '2a',
		title: 'Insert one row (returning the row)',
		variants: ({ raw, db, drizzle }) => {
			let i = 0;
			return {
				raw: () => {
					const v = newItem(i++);
					return raw`insert into items (name, email, qty) values (${v.name}, ${v.email}, ${v.qty}) returning *`;
				},
				sql: () => db.insert(items).values(newItem(i++)).returning().first(),
				drizzle: () => drizzle.insert(dItems).values(newItem(i++)).returning(),
			};
		},
	},
	{
		id: '2b',
		title: 'Insert 100 rows in one statement',
		variants: ({ raw, db, drizzle }) => {
			let i = 0;
			const batch = () => Array.from({ length: 100 }, () => newItem(i++));
			return {
				raw: () => raw`insert into items ${raw(batch())}`,
				sql: () => db.insert(items).values(batch()),
				drizzle: () => drizzle.insert(dItems).values(batch()),
			};
		},
	},

	// 3. Selects
	{
		id: '3a',
		title: 'Select by primary key',
		seed: seedItems,
		variants: ({ raw, db, drizzle }) => {
			const next = cycle(ids);
			return {
				raw: async () =>
					(await raw`select * from items where id = ${next()}`)[0],
				sql: () => db.select().from(items).where(eq(items.id, next())).first(),
				drizzle: async () =>
					(
						await drizzle.select().from(dItems).where(dEq(dItems.id, next()))
					)[0],
			};
		},
	},
	{
		id: '3b',
		title: 'List of 50 rows (where, order by, limit)',
		seed: seedItems,
		variants: ({ raw, db, drizzle }) => ({
			raw: () =>
				raw`select * from items where qty > ${50} order by name asc limit 50`,
			sql: () =>
				db
					.select()
					.from(items)
					.where(gt(items.qty, 50))
					.orderBy(items.name, 'asc')
					.limit(50),
			drizzle: () =>
				drizzle
					.select()
					.from(dItems)
					.where(dGt(dItems.qty, 50))
					.orderBy(asc(dItems.name))
					.limit(50),
		}),
	},
	{
		id: '3c',
		title:
			'Select by primary key, row validation on (the non-production default)',
		seed: seedItems,
		variants: ({ raw, validatedDb }) => {
			const next = cycle(ids);
			return {
				raw: async () =>
					(await raw`select * from items where id = ${next()}`)[0],
				sql: () =>
					validatedDb.select().from(items).where(eq(items.id, next())).first(),
			};
		},
	},

	// 4. Relations: 20 parents, 10 children each
	{
		id: '4a',
		title: '20 projects with their 10 tasks each, one statement (`with`)',
		seed: seedRelations,
		variants: ({ raw, db, drizzle }) => ({
			raw: () => raw`
				select p.id, p.name,
					coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'projectId', t.project_id, 'title', t.title, 'done', t.done))
						from tasks t where t.project_id = p.id), '[]'::jsonb) as tasks
				from projects p`,
			sql: () => db.find(projects, { with: { tasks: true } }),
			drizzle: () => drizzle.query.projects.findMany({ with: { tasks: true } }),
		}),
	},
	{
		id: '4b',
		title:
			'20 projects with their 10 tasks each, batch loader (two statements)',
		seed: seedRelations,
		variants: ({ raw, db, drizzle }) => ({
			raw: async () => {
				const parents = await raw`select * from projects`;
				const ids = parents.map((p: { id: string }) => p.id);
				const children =
					await raw`select * from tasks where project_id in ${raw(ids)}`;
				const byParent = new Map<string, unknown[]>();
				for (const c of children as { project_id: string }[])
					byParent.set(c.project_id, [
						...(byParent.get(c.project_id) ?? []),
						c,
					]);
				return parents.map((p: { id: string }) => ({
					...p,
					tasks: byParent.get(p.id) ?? [],
				}));
			},
			sql: async () => {
				const parents = await db.select().from(projects);
				const tasksOf = db.loader(tasks, tasks.projectId);
				return Promise.all(
					parents.map(async (p) => ({
						...p,
						tasks: await tasksOf.loadAll(p.id),
					})),
				);
			},
			drizzle: async () => {
				const parents = await drizzle.select().from(dProjects);
				const children = await drizzle
					.select()
					.from(dTasks)
					.where(
						inArray(
							dTasks.projectId,
							parents.map((p) => p.id),
						),
					);
				const byParent = new Map<string, unknown[]>();
				for (const c of children)
					byParent.set(c.projectId, [...(byParent.get(c.projectId) ?? []), c]);
				return parents.map((p) => ({ ...p, tasks: byParent.get(p.id) ?? [] }));
			},
		}),
	},

	// 5. Cursor pagination
	{
		id: '5',
		title: 'Cursor pagination, one page of 20',
		seed: async (ctx) => {
			await seedItems(ctx);
			const [row] = (await ctx.admin.unsafe(
				'select id, name from items order by name, id offset 99 limit 1',
			)) as { id: string; name: string }[];
			cursorRow = row as { id: string; name: string };
			const page = await ctx.db
				.repository(items)
				.connection({ first: 100, orderBy: [['name', 'asc']] });
			cursorAfter = page.pageInfo.endCursor ?? undefined;
		},
		variants: ({ raw, db, drizzle }) => {
			const repo = db.repository(items);
			const row = cursorRow as { id: string; name: string };
			return {
				raw: async () => {
					const rows =
						await raw`select * from items where (name, id) > (${row.name}, ${row.id}::uuid) order by name, id limit 21`;
					return { rows: rows.slice(0, 20), hasNext: rows.length > 20 };
				},
				sql: () =>
					repo.connection({
						first: 20,
						after: cursorAfter as string,
						orderBy: [['name', 'asc']],
					}),
				drizzle: async () => {
					const rows = await drizzle
						.select()
						.from(dItems)
						.where(
							sql`(${dItems.name}, ${dItems.id}) > (${row.name}, ${row.id}::uuid)`,
						)
						.orderBy(asc(dItems.name), asc(dItems.id))
						.limit(21);
					return { rows: rows.slice(0, 20), hasNext: rows.length > 20 };
				},
			};
		},
	},

	// 6. Update with an optimistic version
	{
		id: '6',
		title: 'Update by primary key with an optimistic version',
		seed: seedItems,
		variants: ({ raw, db, drizzle }) => {
			const repo = db.repository(items);
			const versions = new Map<string, number>();
			const next = cycle(ids);
			const take = (): [string, number] => {
				const id = next();
				const v = versions.get(id) ?? 1;
				versions.set(id, v + 1);
				return [id, v];
			};
			let i = 0;
			return {
				raw: () => {
					const [id, v] = take();
					return raw`update items set name = ${`renamed-${i++}`}, version = version + 1 where id = ${id} and version = ${v} returning *`;
				},
				sql: () => {
					const [id, v] = take();
					return repo.update(
						id,
						{ name: `renamed-${i++}` },
						{ expectedVersion: v },
					);
				},
				drizzle: () => {
					const [id, v] = take();
					return drizzle
						.update(dItems)
						.set({
							name: `renamed-${i++}`,
							version: sql`${dItems.version} + 1`,
						})
						.where(dAnd(dEq(dItems.id, id), dEq(dItems.version, v)))
						.returning();
				},
			};
		},
	},

	// 7. Transaction with the tenant set (RLS on), three statements
	{
		id: '7',
		title: 'Transaction: tenant set, insert, select, update (RLS on)',
		seed: (ctx) =>
			ctx.admin.unsafe(
				`insert into notes (organisation_id, body) select '${TENANT}', 'note ' || i from generate_series(1, 100) i`,
			),
		variants: ({ raw, db, drizzle }) => {
			let i = 0;
			return {
				raw: () =>
					raw.begin(async (tx) => {
						await tx`select set_config('app.tenant', ${TENANT}, true)`;
						const [note] =
							await tx`insert into notes (organisation_id, body) values (${TENANT}::uuid, ${`n${i++}`}) returning *`;
						await tx`select * from notes where pinned = false limit 20`;
						return tx`update notes set pinned = true where id = ${note.id} returning *`;
					}),
				sql: () =>
					db.transaction(
						async (tx) => {
							const note = await tx
								.insert(notes)
								.values({ organisationId: TENANT, body: `n${i++}` })
								.returning()
								.first();
							await tx
								.select()
								.from(notes)
								.where(eq(notes.pinned, false))
								.limit(20);
							return tx
								.update(notes)
								.set({ pinned: true })
								.where(eq(notes.id, (note as { id: string }).id))
								.returning();
						},
						{ tenant: TENANT },
					),
				drizzle: () =>
					drizzle.transaction(async (tx) => {
						await tx.execute(
							sql`select set_config('app.tenant', ${TENANT}, true)`,
						);
						const [note] = await tx
							.insert(dNotes)
							.values({ organisationId: TENANT, body: `n${i++}` })
							.returning();
						await tx
							.select()
							.from(dNotes)
							.where(dEq(dNotes.pinned, false))
							.limit(20);
						return tx
							.update(dNotes)
							.set({ pinned: true })
							.where(dEq(dNotes.id, (note as { id: string }).id))
							.returning();
					}),
			};
		},
	},

	// 8. jsonb
	{
		id: '8a',
		title: 'jsonb write (a document of about 1 KB)',
		variants: ({ raw, db, drizzle }) => {
			let i = 0;
			return {
				raw: () =>
					raw`insert into docs (data) values (${JSON.stringify(payload(i++))}::text::jsonb) returning *`,
				sql: () =>
					db
						.insert(docs)
						.values({ data: payload(i++) })
						.returning()
						.first(),
				drizzle: () =>
					drizzle
						.insert(dDocs)
						.values({ data: payload(i++) })
						.returning(),
			};
		},
	},
	{
		id: '8b',
		title: 'jsonb read by primary key',
		seed: async (ctx) => {
			await ctx.admin.unsafe(
				`insert into docs (data) select ${`'${JSON.stringify(payload(0))}'`}::jsonb from generate_series(1, 200)`,
			);
			docIds = (
				(await ctx.admin.unsafe('select id from docs')) as { id: string }[]
			).map((r) => r.id);
		},
		variants: ({ raw, db, drizzle }) => {
			const next = cycle(docIds);
			return {
				raw: async () =>
					(await raw`select * from docs where id = ${next()}`)[0],
				sql: () => db.select().from(docs).where(eq(docs.id, next())).first(),
				drizzle: async () =>
					(await drizzle.select().from(dDocs).where(dEq(dDocs.id, next())))[0],
			};
		},
	},
];

let ids: string[] = [];
let docIds: string[] = [];

async function seedRelations(ctx: Context): Promise<void> {
	await ctx.admin.unsafe(
		`insert into projects (name) select 'project ' || i from generate_series(1, 20) i`,
	);
	await ctx.admin.unsafe(
		`insert into tasks (project_id, title, done)
		 select p.id, 'task ' || t, t % 2 = 0 from projects p, generate_series(1, 10) t`,
	);
}

/** Loads what the seed of a scenario left for its variants (ids to read or update). */
export async function afterSeed(ctx: Context): Promise<void> {
	ids = await itemIds(ctx);
}
