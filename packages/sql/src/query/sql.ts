import { UsageError } from '../errors';
import { type AnyTable, ColRef, tableMeta } from '../schema';
import {
	type Compiled,
	compile,
	type ParamCtx,
	qualified,
	tableSql,
} from './context';
import { Expr } from './expr';
import { stringifyJson } from './json-text';
import { type Runtime, runRows } from './run';

/** A value bound as a parameter. Plain objects are sent as JSON text. */
export type SqlParam =
	| string
	| number
	| bigint
	| boolean
	| Date
	| Uint8Array
	| null
	| readonly SqlParam[]
	| { readonly [key: string]: SqlParam };

/** What a `sql` template accepts: a bound value, a column, a table or another fragment. */
export type Interpolation = SqlParam | ColRef | AnyTable | Expr;

const isTable = (v: object): v is AnyTable => tableMeta in v;

function writeInterpolation(value: Interpolation, ctx: ParamCtx): string {
	if (value instanceof ColRef) return qualified(value, ctx);
	if (value instanceof Expr) return value.build(ctx);
	if (typeof value === 'object' && value !== null) {
		if (isTable(value)) return tableSql(value, ctx);
		if (
			!(value instanceof Date) &&
			!(value instanceof Uint8Array) &&
			!Array.isArray(value)
		) {
			return ctx.push(stringifyJson(value));
		}
	}
	return ctx.push(value);
}

/**
 * A raw, typed statement or fragment. `Row` is declared, not checked. Made by
 * `db.sql` or `tx.sql`, it is bound to its executor: awaiting it runs it.
 */
export class SqlQuery<Row = Record<string, unknown>>
	extends Expr
	implements PromiseLike<Row[]>
{
	declare readonly rowType: Row;
	constructor(
		private readonly strings: readonly string[],
		private readonly values: readonly Interpolation[],
		private readonly runtime: Runtime | undefined = undefined,
	) {
		super();
	}

	build(ctx: ParamCtx): string {
		let text = this.strings[0] ?? '';
		this.values.forEach((value, i) => {
			text += writeInterpolation(value, ctx) + (this.strings[i + 1] ?? '');
		});
		return text;
	}

	private bound(): Runtime {
		if (!this.runtime)
			throw new UsageError(
				'This SQL fragment is not bound to a db: write it with db.sql or tx.sql.',
			);
		return this.runtime;
	}

	toSQL(): Compiled {
		return compile(this, this.bound().names);
	}

	async all(): Promise<Row[]> {
		return (await runRows(this, {}, this.bound())) as Row[];
	}

	async first(): Promise<Row | undefined> {
		return (await this.all())[0];
	}

	// biome-ignore lint/suspicious/noThenProperty: builders are thenable on purpose: awaiting one runs it
	then<A = Row[], B = never>(
		onFulfilled?: ((value: Row[]) => A | PromiseLike<A>) | null,
		onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		return this.all().then(onFulfilled, onRejected);
	}
}

class RawSql extends Expr {
	constructor(private readonly text: string) {
		super();
	}
	build(): string {
		return this.text;
	}
}

/** Raw fragments that need no db: `raw`, `param` and `join`. */
export const sqlFragments = {
	/** Inlines trusted SQL text, never user input. */
	raw: (text: string): Expr => new RawSql(text),
	/** A parameter typed by the column it is compared with. */
	param: <T extends SqlParam>(
		_column: { readonly phantom: { readonly type: T } },
		value: T,
	): Expr => new SqlQuery(['', ''], [value]),
	/** Joins fragments with a separator (a comma by default). */
	join: (parts: readonly Expr[], separator = ', '): Expr =>
		new SqlQuery(['', ...parts.slice(1).map(() => separator), ''], parts),
};

/**
 * The tag of `db.sql`: `db.sql<{ id: string }>\`select ${orders.id} from ${orders} where ${orders.total} > ${min}\``.
 * Values become parameters; columns and tables become quoted identifiers.
 */
export const makeSql = (runtime: Runtime) =>
	Object.assign(
		<Row = Record<string, unknown>>(
			strings: TemplateStringsArray,
			...values: Interpolation[]
		): SqlQuery<Row> => new SqlQuery<Row>(strings, values, runtime),
		sqlFragments,
	);
