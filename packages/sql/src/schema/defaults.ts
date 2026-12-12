/** A fragment of SQL the database evaluates (a default, an index predicate). */
export class SqlExpression {
	constructor(readonly text: string) {}
}

/** Wraps SQL text as an expression: `sqlExpr('now()')`. The text is not escaped. */
export const sqlExpr = (text: string): SqlExpression => new SqlExpression(text);

/** The database's current time to the millisecond, as JavaScript dates hold it, as a column default. */
export const now = (): SqlExpression =>
	sqlExpr(`date_trunc('milliseconds', now())`);

/** A UUIDv7 generated in TypeScript when a row is inserted. Pass it to `.default()`. */
export const uuidv7 = (): string => Bun.randomUUIDv7();

/** What a column does when an insert leaves it out. */
export type ColumnDefault<T> =
	| { readonly kind: 'value'; readonly value: T }
	| { readonly kind: 'sql'; readonly expression: SqlExpression }
	| { readonly kind: 'generate'; readonly generate: () => T };
