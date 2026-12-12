import { z } from 'zod';
import {
	type AnyTable,
	type ColRef,
	type ColumnsOf,
	type Row,
	selectSchema,
} from '../../schema';
import {
	type Buildable,
	type Compiled,
	compile,
	type ParamCtx,
	qualified,
	quote,
} from '../context';
import { collectCtes, writeWith } from '../ctes';
import { type RowShape, Runnable, type Runtime, runCount } from '../run';
import type { Picked } from '../select';
import { refsOf } from '../tables';
import { columnOf } from './values';

type ColumnsOfTable<T extends AnyTable> = Readonly<
	Record<string, ColRef<ColumnsOf<T>, string, unknown, boolean>>
>;

export abstract class Mutation<T extends AnyTable>
	implements Buildable, PromiseLike<{ count: number }>
{
	protected constructor(
		protected readonly runtime: Runtime,
		protected readonly table: T,
		protected readonly withs: readonly AnyTable[],
	) {}

	protected abstract buildCore(ctx: ParamCtx): string;
	protected abstract readonly usedTables: readonly AnyTable[];

	build(ctx: ParamCtx): string {
		const defs = collectCtes([...this.usedTables, ...this.withs]);
		return writeWith(defs, ctx) + this.buildCore(ctx);
	}

	toSQL(): Compiled {
		return compile(this, this.runtime.names);
	}

	/** Runs the statement and reports the number of rows it affected. */
	count(): Promise<{ count: number }> {
		return runCount(this, this.runtime);
	}

	/** Awaiting a mutation runs it and gives the number of rows it affected. */
	// biome-ignore lint/suspicious/noThenProperty: builders are thenable on purpose: awaiting one runs it
	then<A = { count: number }, B = never>(
		onFulfilled?: ((value: { count: number }) => A | PromiseLike<A>) | null,
		onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		return this.count().then(onFulfilled, onRejected);
	}

	/** Returns every column of the affected rows. */
	returning(): ReturningQuery<Row<T>>;
	/** Returns the named columns of the affected rows. */
	returning<const F extends ColumnsOfTable<T>>(
		fields: F,
	): ReturningQuery<Picked<F, never>>;
	returning(
		fields?: Readonly<Record<string, ColRef>>,
	): ReturningQuery<Record<string, unknown>> {
		return new ReturningQuery(this.runtime, this, this.table, fields);
	}
}

/** A mutation with a `returning` clause: it yields rows like a select. */
export class ReturningQuery<R> extends Runnable<R> {
	constructor(
		runtime: Runtime,
		private readonly mutation: Buildable,
		private readonly table: AnyTable,
		private readonly fields: Readonly<Record<string, ColRef>> | undefined,
	) {
		super(runtime);
	}

	build(ctx: ParamCtx): string {
		const list = this.fields
			? Object.entries(this.fields).map(
					([alias, ref]) => `${qualified(ref, ctx)} as ${quote(alias)}`,
				)
			: Object.entries(refsOf(this.table)).map(
					([key, ref]) => `${qualified(ref, ctx)} as ${quote(key)}`,
				);
		return `${this.mutation.build(ctx)} returning ${list.join(', ')}`;
	}

	protected shape(): RowShape {
		const table = this.table;
		const fields = this.fields;
		if (!fields) return { write: true, schema: () => selectSchema(table) };
		return {
			write: true,
			schema: () =>
				z.object(
					Object.fromEntries(
						Object.entries(fields).map(([alias, ref]) => {
							const column = columnOf(table, ref.key);
							return [
								alias,
								column.meta.notNull ? column.zod : column.zod.nullable(),
							];
						}),
					),
				),
		};
	}
}
