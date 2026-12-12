import { describe, expect, test } from 'bun:test';
import { diffSnapshots, renderSteps } from '../migrate/diff/index';
import { emptySnapshot, snapshotOf } from '../migrate/snapshot';
import { type Insert, insertSchema, nameTables, updateSchema } from '../schema';
import { createTestDatabases } from '../testing';
import { recorder } from './recorder';
import { matches, rank } from './search';
import * as fixtures from './search.fixtures';
import { articles, plain } from './search.fixtures';

const { db } = recorder(fixtures);

describe('full-text search (SQL)', () => {
	test('the generated column and its GIN index are in the migration', () => {
		const steps = diffSnapshots(emptySnapshot, snapshotOf({ articles }));
		const sql = steps.map((s) => s.sql);
		expect(sql[0]).toBe('create extension if not exists unaccent');
		expect(sql[1]).toContain('create or replace function "softistx_unaccent"');
		const create = sql.find((s) => s.startsWith('create table'));
		expect(create).toContain(
			`"search" tsvector generated always as (setweight(to_tsvector('french'::regconfig, softistx_unaccent(coalesce("title", ''))), 'A') || to_tsvector('french'::regconfig, softistx_unaccent(coalesce("body", '')))) stored not null`,
		);
		expect(sql).toContain(
			'create index "articles_search_idx" on "articles" using gin ("search")',
		);
		expect(sql).toContain(
			'create index "articles_profile_idx" on "articles" using gin ("profile")',
		);
		expect(renderSteps(steps)).toContain('$$');
	});

	test('no unaccent: no extension step', () => {
		const sql = diffSnapshots(emptySnapshot, snapshotOf({ plain })).map(
			(s) => s.sql,
		);
		expect(sql.some((s) => s.includes('unaccent'))).toBe(false);
		expect(snapshotOf({ plain }).features).toBeUndefined();
	});

	test('adding a vector to an existing table, and changing its sources', () => {
		const before = snapshotOf({ articles });
		const changed = JSON.parse(JSON.stringify(before)) as typeof before;
		const col = changed.tables[0]?.columns.find((c) => c.name === 'search');
		if (!col) throw new Error('missing');
		(col as { generated?: string }).generated =
			`to_tsvector('simple'::regconfig, "title")`;
		const steps = diffSnapshots(changed, before).map((s) => s.sql);
		expect(steps).toEqual([
			'drop index "articles_search_idx"',
			'alter table "articles" drop column "search"',
			expect.stringContaining(
				'alter table "articles" add column "search" tsvector generated always as',
			),
			'create index "articles_search_idx" on "articles" using gin ("search")',
		]);
	});

	test('matches and rank use the declared language and accent folding', () => {
		const q = db
			.select({
				title: articles.title,
				score: rank(articles.search, 'thé vert'),
			})
			.from(articles)
			.search(articles.search, 'thé vert');
		const { text, params } = q.toSQL();
		expect(text).toContain(
			`"articles"."search" @@ websearch_to_tsquery('french'::regconfig, softistx_unaccent($2::text))`,
		);
		expect(text).toContain(
			`order by ts_rank("articles"."search", websearch_to_tsquery('french'::regconfig, softistx_unaccent($3::text)))::float8 desc`,
		);
		expect(params).toEqual(['thé vert', 'thé vert', 'thé vert']);
		expect(
			db
				.select({ x: articles.title })
				.from(articles)
				.search(articles.search, 'a', { rank: false })
				.toSQL().text,
		).not.toContain('order by');
	});

	test('a column that is not a search vector is refused', () => {
		expect(() =>
			matches(articles.title, 'x').build({
				push: () => '$1',
				names: nameTables(fixtures),
			} as never),
		).toThrow('not a searchVector()');
	});

	test('a source that is not a column is refused when the table is declared', async () => {
		const { table, text, searchVector } = await import('../schema');
		expect(() =>
			table({
				a: text(),
				s: searchVector({ from: ['nope'], language: 'simple' }),
			}),
		).toThrow('not a column');
		expect(() =>
			table({
				a: text(),
				s: searchVector({ from: ['a'], language: "x'; drop" }),
			}),
		).toThrow('configuration name');
	});

	test('generated columns are never written', () => {
		const ok = insertSchema(articles).safeParse({ title: 't' });
		expect(ok.success).toBe(true);
		expect(
			'search' in (updateSchema(articles) as never as { shape: object }).shape,
		).toBe(false);
		// @ts-expect-error a generated column is not insertable
		const bad: Insert<typeof articles> = { title: 't', search: 'x' };
		void bad;
	});
});

const dbs = await createTestDatabases({ schema: fixtures });

describe.skipIf(!dbs.available)('full-text search (PostgreSQL)', () => {
	const t = dbs.useTestDb();

	test('finds accented, stemmed text and ranks title matches first', async () => {
		await t.db.insert(articles).values([
			{ title: 'Le thé vert', body: 'une boisson chaude' },
			{ title: 'Café', body: 'on préfère parfois le the vert au matin' },
			{ title: 'Jardin', body: 'des roses et des arbres' },
		]);
		const rows = await t.db
			.select({
				title: articles.title,
				score: rank(articles.search, 'THE vert'),
			})
			.from(articles)
			.search(articles.search, 'THE vert');
		expect(rows.map((r) => r.title)).toEqual(['Le thé vert', 'Café']);
		expect(rows[0]?.score).toBeGreaterThan(rows[1]?.score ?? 0);

		const stem = await t.db
			.select({ title: articles.title })
			.from(articles)
			.search(articles.search, 'arbre');
		expect(stem).toEqual([{ title: 'Jardin' }]);

		const excluded = await t.db
			.select({ title: articles.title })
			.from(articles)
			.search(articles.search, 'vert -café');
		expect(excluded).toEqual([{ title: 'Le thé vert' }]);
	});

	test('the vector follows updates and a plain vector needs no extension', async () => {
		await t.db.insert(plain).values([{ title: 'Hello World' }]);
		const hit = await t.db
			.select({ title: plain.title })
			.from(plain)
			.where(matches(plain.search, 'world'));
		expect(hit).toEqual([{ title: 'Hello World' }]);
		await t.db.query(
			`update articles set title = 'Océan' where title = 'Jardin'`,
		);
		const moved = await t.db
			.select({ title: articles.title })
			.from(articles)
			.search(articles.search, 'ocean');
		expect(moved).toEqual([{ title: 'Océan' }]);
		const syntax = await t.db
			.select({ title: articles.title })
			.from(articles)
			.search(articles.search, `"unclosed (or`);
		expect(Array.isArray(syntax)).toBe(true);
	});
});
