import type { z } from 'zod';
import type { Executor } from '../connection/types';
import {
	type Buildable,
	type Compiled,
	compile,
	type ParamCtx,
} from './context';

export interface RunOptions {
	/**
	 * Validates every returned row against the schema derived from the tables.
	 * Defaults to on outside production (`NODE_ENV !== 'production'`).
	 */
	readonly validate?: boolean | undefined;
}

let globalValidate: boolean | undefined;

/** Sets the default of `RunOptions.validate` for the process; `undefined` restores the NODE_ENV rule. */
export function setRowValidation(value: boolean | undefined): void {
	globalValidate = value;
}

export const shouldValidate = (options?: RunOptions): boolean =>
	options?.validate ??
	globalValidate ??
	process.env['NODE_ENV'] !== 'production';

/** A returned row did not match the schema derived from its tables. */
export class RowValidationError extends Error {
	constructor(
		readonly index: number,
		readonly issues: readonly z.core.$ZodIssue[],
	) {
		super(
			`Row ${index} does not match its schema: ${issues
				.map((i) => `${i.path.join('.') || '(row)'}: ${i.message}`)
				.join('; ')}`,
		);
		this.name = 'RowValidationError';
	}
}

/** How a statement's rows come back: their reshaping and their schema. */
export interface RowShape {
	decode?(row: Record<string, unknown>): Record<string, unknown>;
	schema?(): z.ZodType | undefined;
}

export async function runRows(
	source: Buildable,
	shape: RowShape,
	executor: Executor,
	options?: RunOptions,
): Promise<Record<string, unknown>[]> {
	const { text, params } = compile(source);
	const raw = await executor.query<Record<string, unknown>>(text, params);
	const rows = Array.from(raw, (row) => shape.decode?.(row) ?? row);
	if (shouldValidate(options)) {
		const schema = shape.schema?.();
		if (schema) {
			rows.forEach((row, index) => {
				const parsed = schema.safeParse(row);
				if (!parsed.success) {
					throw new RowValidationError(index, parsed.error.issues);
				}
			});
		}
	}
	return rows;
}

/** A statement that returns rows of type `R`. */
export abstract class Runnable<R> implements Buildable {
	declare readonly resultType: R;
	abstract build(ctx: ParamCtx): string;
	protected abstract shape(): RowShape;

	toSQL(): Compiled {
		return compile(this);
	}

	async run(executor: Executor, options?: RunOptions): Promise<R[]> {
		return (await runRows(this, this.shape(), executor, options)) as R[];
	}

	async first(
		executor: Executor,
		options?: RunOptions,
	): Promise<R | undefined> {
		return (await this.run(executor, options))[0];
	}
}

/** Runs a statement that returns no rows: the number of rows it affected. */
export async function runCount(
	source: Buildable,
	executor: Executor,
): Promise<{ count: number }> {
	const { text, params } = compile(source);
	const result: { length: number; count?: number | null } =
		await executor.query(text, params);
	return { count: result.count ?? result.length };
}
