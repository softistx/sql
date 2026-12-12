import type { z } from 'zod';
import type { Executor } from '../connection/types';
import { RowValidationError } from '../errors';
import {
	type Buildable,
	type Compiled,
	compile,
	type Names,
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

/** How a statement's rows come back: their reshaping and their schema. */
export interface RowShape {
	decode?(row: Record<string, unknown>): Record<string, unknown>;
	schema?(): z.ZodType | undefined;
	/** The statement writes (`returning`): a failed read-back still leaves the write done. */
	write?: boolean;
}

/** What a built statement runs on: an executor and the names of the db's schema. */
export interface Runtime {
	readonly executor: Executor;
	readonly names: Names;
	/** Overrides the row validation default for this db. */
	readonly validate?: boolean | undefined;
	/** True on a db's own statements: each one commits at once, outside any transaction. */
	readonly autocommit?: boolean | undefined;
}

export async function runRows(
	source: Buildable,
	shape: RowShape,
	runtime: Runtime,
	options?: RunOptions,
): Promise<Record<string, unknown>[]> {
	const { text, params } = compile(source, runtime.names);
	const raw = await runtime.executor.query<Record<string, unknown>>(
		text,
		params,
	);
	const rows = Array.from(raw, (row) => shape.decode?.(row) ?? row);
	if (shouldValidate({ validate: options?.validate ?? runtime.validate })) {
		const schema = shape.schema?.();
		if (schema) {
			rows.forEach((row, index) => {
				const parsed = schema.safeParse(row);
				if (!parsed.success) {
					throw new RowValidationError(
						index,
						parsed.error.issues,
						shape.write
							? runtime.autocommit
								? 'committed'
								: 'uncommitted'
							: undefined,
					);
				}
			});
		}
	}
	return rows;
}

/**
 * A statement bound to its db or transaction. Awaiting it runs it and gives
 * its rows; `.all()` and `.first()` say it explicitly; `toSQL()` inspects it.
 */
export abstract class Runnable<R> implements Buildable, PromiseLike<R[]> {
	declare readonly resultType: R;
	protected constructor(protected readonly runtime: Runtime) {}
	abstract build(ctx: ParamCtx): string;
	protected abstract shape(): RowShape;

	toSQL(): Compiled {
		return compile(this, this.runtime.names);
	}

	async all(options?: RunOptions): Promise<R[]> {
		return (await runRows(this, this.shape(), this.runtime, options)) as R[];
	}

	async first(options?: RunOptions): Promise<R | undefined> {
		return (await this.all(options))[0];
	}

	// biome-ignore lint/suspicious/noThenProperty: builders are thenable on purpose: awaiting one runs it
	then<A = R[], B = never>(
		onFulfilled?: ((value: R[]) => A | PromiseLike<A>) | null,
		onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		return this.all().then(onFulfilled, onRejected);
	}
}

/** Runs a statement that returns no rows: the number of rows it affected. */
export async function runCount(
	source: Buildable,
	runtime: Runtime,
): Promise<{ count: number }> {
	const { text, params } = compile(source, runtime.names);
	const result: { length: number; count?: number | null } =
		await runtime.executor.query(text, params);
	return { count: result.count ?? result.length };
}
