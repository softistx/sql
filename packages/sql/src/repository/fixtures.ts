import { integer, table, text, uuid, uuidPrimaryKey } from '../schema';

export const projects = table(
	{
		id: uuidPrimaryKey(),
		organisationId: uuid().notNull(),
		name: text().notNull(),
		rank: integer().notNull().default(0),
	},
	{ tenant: 'organisationId', softDelete: true, actors: true, version: true },
);

export const tasks = table(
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

export const notes = table({
	id: uuidPrimaryKey(),
	body: text().notNull(),
});

/** The role specs connect as: not a superuser and not the owner, so policies apply. */
export const APP_ROLE = 'sql_app';

/** Tables without a tenant: a repository on them needs no `set_config`. */
export const folders = table(
	{
		id: uuidPrimaryKey(),
		name: text().notNull(),
	},
	{ softDelete: true, version: true },
);

export const files = table(
	{
		id: uuidPrimaryKey(),
		folderId: uuid()
			.references(() => folders.id, { onDelete: 'cascade' })
			.notNull(),
		name: text().notNull(),
	},
	{ softDelete: true },
);
