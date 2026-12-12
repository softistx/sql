import { relations } from '../relations/define';
import { projects, tasks } from '../repository/fixtures';
import { table, text, uuid, uuidPrimaryKey } from '../schema';

export { projects, tasks };

/** Not a tenant table: shared by every tenant. */
export const labels = table({
	id: uuidPrimaryKey(),
	projectId: uuid().notNull(),
	name: text().notNull(),
});

export const projectRelations = relations(projects, ({ many }) => ({
	tasks: many(tasks, { from: projects.id, to: tasks.projectId }),
	labels: many(labels, { from: projects.id, to: labels.projectId }),
}));

export const taskRelations = relations(tasks, ({ one }) => ({
	project: one(projects, { from: tasks.projectId, to: projects.id }),
}));
