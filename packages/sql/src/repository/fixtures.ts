import { integer, table, text, uuid, uuidPrimaryKey } from '../schema';

export const projects = table(
	'projects',
	{
		id: uuidPrimaryKey(),
		organisationId: uuid().notNull(),
		name: text().notNull(),
		rank: integer().notNull().default(0),
	},
	{ tenant: 'organisationId', softDelete: true, actors: true, version: true },
);

export const tasks = table(
	'tasks',
	{
		id: uuidPrimaryKey(),
		organisationId: uuid().notNull(),
		projectId: uuid()
			.references(() => projects.id, { onDelete: 'cascade' })
			.notNull(),
		title: text().notNull(),
	},
	{ tenant: 'organisationId', softDelete: true, actors: true, version: true },
);

export const notes = table('notes', {
	id: uuidPrimaryKey(),
	body: text().notNull(),
});

/** The role specs connect as: not a superuser and not the owner, so policies apply. */
export const APP_ROLE = 'sql_app';
