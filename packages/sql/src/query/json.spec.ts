import { describe, expect, expectTypeOf, test } from 'bun:test';
import type { z } from 'zod';
import { type Insert, insertSchema, type Row, selectSchema } from '../schema';
import { createTestDatabases } from '../testing';
import { and, eq } from './expr';
import {
	jsonContainedBy,
	jsonContains,
	jsonGet,
	jsonHasAllKeys,
	jsonHasAnyKey,
	jsonHasKey,
	jsonPath,
	jsonPathText,
	jsonText,
} from './json';
import { recorder } from './recorder';
import * as fixtures from './search.fixtures';
import { articles, type profileSchema } from './search.fixtures';

const profile: z.infer<typeof profileSchema> = {
	plan: 'pro',
	tags: ['a', 'b'],
	address: { city: 'Douala', zip: '237' },
};

const { db } = recorder(fixtures);

describe('typed jsonb columns', () => {
	test('row and insert types follow the Zod schema', () => {
		expectTypeOf<Row<typeof articles>['profile']>().toEqualTypeOf<z.infer<
			typeof profileSchema
		> | null>();
		expectTypeOf<Insert<typeof articles>['profile']>().toEqualTypeOf<
			z.infer<typeof profileSchema> | null | undefined
		>();
	});

	test('derived schemas validate the document', () => {
		const ok = insertSchema(articles).safeParse({ title: 't', profile });
		expect(ok.success).toBe(true);
		const bad = insertSchema(articles).safeParse({
			title: 't',
			profile: { ...profile, plan: 'gold' },
		});
		expect(bad.success).toBe(false);
		expect(selectSchema(articles).safeParse({}).success).toBe(false);
	});

	test('path helpers compile to jsonb operators and type their result', () => {
		const q = db
			.select({
				city: jsonPath(articles.profile, ['address', 'city']),
				plan: jsonGet(articles.profile, 'plan'),
				planText: jsonText(articles.profile, 'plan'),
			})
			.from(articles)
			.where(jsonContains(articles.profile, { address: { city: 'Douala' } }));
		const { text, params } = q.toSQL();
		expect(text).toContain(
			`"articles"."profile" #> '{"address","city"}' as "city"`,
		);
		expect(text).toContain(`"articles"."profile" -> 'plan' as "plan"`);
		expect(text).toContain(`"articles"."profile" ->> 'plan' as "planText"`);
		expect(text).toContain(`"articles"."profile" @> $1::text::jsonb`);
		expect(params).toEqual([JSON.stringify({ address: { city: 'Douala' } })]);
		expectTypeOf(q.resultType).toEqualTypeOf<{
			city: string | null;
			plan: 'free' | 'pro' | null;
			planText: string | null;
		}>();
	});

	test('keys are escaped in literals', () => {
		const { text } = db
			.select({
				x: jsonPathText(articles.profile, ["a'b" as never, 'c"d']),
			})
			.from(articles)
			.toSQL();
		expect(text).toContain(`#>> '{"a''b","c\\"d"}'`);
	});

	test('rejects keys the schema does not have', () => {
		// @ts-expect-error not a key of the profile
		jsonGet(articles.profile, 'missing');
		// @ts-expect-error not a key of the address
		jsonPath(articles.profile, ['address', 'country']);
	});
});

const dbs = await createTestDatabases({ schema: fixtures });

describe.skipIf(!dbs.available)('jsonb operators (PostgreSQL)', () => {
	const t = dbs.useTestDb();

	test('filters and reads through paths', async () => {
		await t.db.insert(articles).values([
			{ title: 'one', profile },
			{
				title: 'two',
				profile: { plan: 'free', tags: ['c'], address: { city: 'Yaoundé' } },
			},
			{ title: 'three' },
		]);
		const rows = await t.db
			.select({
				title: articles.title,
				city: jsonPath(articles.profile, ['address', 'city']),
				zip: jsonPathText(articles.profile, ['address', 'zip']),
				plan: jsonGet(articles.profile, 'plan'),
			})
			.from(articles)
			.where(jsonContains(articles.profile, { plan: 'pro' }));
		expect(rows).toEqual([
			{ title: 'one', city: 'Douala', zip: '237', plan: 'pro' },
		]);

		const free = await t.db
			.select({ title: articles.title })
			.from(articles)
			.where(eq(jsonText(articles.profile, 'plan'), 'free'));
		expect(free).toEqual([{ title: 'two' }]);

		const tagged = await t.db
			.select({ title: articles.title })
			.from(articles)
			.where(
				and(
					jsonContains(articles.profile, { tags: ['a'] }),
					jsonHasKey(articles.profile, 'address'),
				),
			);
		expect(tagged).toEqual([{ title: 'one' }]);

		const any = await t.db
			.select({ title: articles.title })
			.from(articles)
			.where(jsonHasAnyKey(articles.profile, ['plan', 'tags']));
		expect(any).toHaveLength(2);
		const all = await t.db
			.select({ title: articles.title })
			.from(articles)
			.where(jsonHasAllKeys(articles.profile, ['plan', 'tags', 'address']));
		expect(all).toHaveLength(2);
		const inside = await t.db
			.select({ title: articles.title })
			.from(articles)
			.where(
				jsonContainedBy(articles.profile, {
					...profile,
					tags: ['a', 'b', 'z'],
				}),
			);
		expect(inside).toEqual([{ title: 'one' }]);
	});
});
