import type { Executor } from '../connection/types';
import { type AnyTable, ColRef, metaOf, tableMeta } from '../schema';
import { type Compiled, compile, type ParamCtx, quote } from './context';
import { Expr } from './expr';
import type { RunOptions } from './run';
import { runRows } from './run';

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
	if (value instanceof ColRef) return value.qualified;
	if (value instanceof Expr) return value.build(ctx);
	if (typeof value === 'object' && value !== null) {
		if (isTable(value)) return quote(metaOf(value).dbName);
		if (
			!(value instanceof Date) &&
			!(value instanceof Uint8Array) &&
			!Array.isArray(value)
		) {
			return ctx.push(JSON.stringify(value));
		}
	}
	return ctx.push(value);
}

/** A raw, typed statement or fragment. `Row` is declared, not checked. */
export class SqlQuery<Row = Record<string, unknown>> extends Expr {
	declare readonly rowType: Row;
	constructor(
		private readonly strings: readonly string[],
		private readonly values: readonly Interpolation[],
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

	toSQL(): Compiled {
		return compile(this);
	}

	async run(executor: Executor, options?: RunOptions): Promise<Row[]> {
		return (await runRows(this, {}, executor, options)) as Row[];
	}

	async first(
		executor: Executor,
		options?: RunOptions,
	): Promise<Row | undefined> {
		return (await this.run(executor, options))[0];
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

function tag<Row = Record<string, unknown>>(
	strings: TemplateStringsArray,
	...values: Interpolation[]
): SqlQuery<Row> {
	return new SqlQuery<Row>(strings, values);
}

/**
 * Raw SQL typed by declaration: `sql<{ id: string }>\`select ${orders.id} from ${orders} where ${orders.total} > ${min}\``.
 * Values become parameters; columns and tables become quoted identifiers.
 */
export const sql = Object.assign(tag, {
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
});
