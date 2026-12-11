import { z } from 'zod';
import {
	index,
	jsonb,
	searchVector,
	table,
	text,
	uuidPrimaryKey,
} from '../schema';

export const profileSchema = z.object({
	plan: z.enum(['free', 'pro']),
	tags: z.array(z.string()),
	address: z.object({ city: z.string(), zip: z.string().optional() }),
});

export const articles = table(
	'articles',
	{
		id: uuidPrimaryKey(),
		title: text().notNull(),
		body: text().notNull().default(''),
		profile: jsonb(profileSchema),
		search: searchVector({
			from: [{ column: 'title', weight: 'A' }, 'body'],
			language: 'french',
			unaccent: true,
		}),
	},
	{ indexes: (c) => [index(c.profile).using('gin')] },
);

export const plain = table('plainDocs', {
	id: uuidPrimaryKey(),
	title: text().notNull(),
	search: searchVector({ from: ['title'], language: 'simple' }),
});
