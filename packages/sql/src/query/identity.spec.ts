import { describe, expectTypeOf, test } from 'bun:test';
import { table, text, uuid, uuidPrimaryKey } from '../schema';
import { eq } from './expr';
import { recorder } from './recorder';

// `owners` and `members` have different column maps; `members` is a strict
// superset of `owners`' columns. Left-join nullability must not confuse them.
const owners = table({ id: uuidPrimaryKey(), name: text().notNull() });
const members = table({
	id: uuidPrimaryKey(),
	name: text().notNull(),
	ownerId: uuid().notNull(),
});
const twins = table({ id: uuidPrimaryKey(), name: text().notNull() });
const schema = { owners, members };
const { db } = recorder(schema);

describe('table identity (checked by bun check)', () => {
	test('a superset column map is not the same table in a left join', () => {
		const q = db
			.select({ own: owners.name, member: members.name })
			.from(owners)
			.leftJoin(members, eq(owners.id, members.ownerId));
		expectTypeOf(q.resultType).toEqualTypeOf<{
			own: string;
			member: string | null;
		}>();
	});

	test('select all over several tables is keyed by the schema', () => {
		const q = db
			.select()
			.from(owners)
			.innerJoin(members, eq(owners.id, members.ownerId));
		expectTypeOf<keyof typeof q.resultType>().toEqualTypeOf<
			'owners' | 'members'
		>();
	});

	test('identical column maps share one identity (documented)', () => {
		expectTypeOf<typeof owners>().toEqualTypeOf<typeof twins>();
	});
});
