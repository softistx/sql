/** A compiled statement: positional parameters only, never an interpolated value. */
export interface Compiled {
	readonly text: string;
	readonly params: readonly unknown[];
}

/** Collects the parameters of one statement and numbers them `$1`, `$2`, … */
export class ParamCtx {
	readonly params: unknown[] = [];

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

export function compile(source: Buildable): Compiled {
	const ctx = new ParamCtx();
	const text = source.build(ctx);
	return { text, params: ctx.params };
}
