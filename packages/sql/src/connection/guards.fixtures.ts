import { jsonb, table, uuid, uuidPrimaryKey } from '../schema';

export { projects } from '../repository/fixtures';

/** A table with a jsonb column and no tenant. */
export const documents = table({
	id: uuidPrimaryKey(),
	body: jsonb().notNull(),
	extra: jsonb(),
});

/** A tenant-free table the repository reads without a transaction. */
export const refs = table({
	id: uuidPrimaryKey(),
	owner: uuid(),
});
