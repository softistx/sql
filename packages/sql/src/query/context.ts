import type { AnyTable, ColRef } from '../schema';
import { aliasOf } from '../schema/alias';

/** A compiled statement: positional parameters only, never an interpolated value. */
export interface Compiled {
	readonly text: string;
	readonly params: readonly unknown[];
}

/** Resolves a table to its database name (and its schema key) while a statement is written. */
export interface Names {
	nameOf(t: AnyTable): string;
	keyOf(t: AnyTable): string;
	/** The relations declared on a table in the schema, by name. */
	relationsOf(t: AnyTable): Readonly<Record<string, unknown>>;
}

/** Collects the parameters of one statement and numbers them `$1`, `$2`, … */
export class ParamCtx {
	readonly params: unknown[] = [];

	constructor(readonly names: Names) {}

	push(value: unknown): string {
		this.params.push(value);
		return `$${this.params.length}`;
	}
}

/** Anything that writes SQL into a statement being compiled. */
export interface Buildable {
	build(ctx: ParamCtx): string;
}

/** Quotes an identifier. */
export const quote = (name: string): string =>
	`"${name.replaceAll('"', '""')}"`;

/** A table as `from` writes it: its quoted database name, and `as` its alias. */
export const tableSql = (t: AnyTable, ctx: ParamCtx): string => {
	const aliased = aliasOf(t);
	return aliased
		? `${quote(ctx.names.nameOf(aliased.source))} as ${quote(aliased.name)}`
		: quote(ctx.names.nameOf(t));
};

/** A column as an expression writes it: `"orders"."total"`, or under its query alias. */
export const qualified = (ref: ColRef, ctx: ParamCtx): string =>
	`${quote(ref.alias ?? ctx.names.nameOf(ref.table))}.${quote(ref.dbName)}`;

export function compile(source: Buildable, names: Names): Compiled {
	const ctx = new ParamCtx(names);
	const text = source.build(ctx);
	return { text, params: ctx.params };
}
