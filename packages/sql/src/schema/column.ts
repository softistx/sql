import { z } from 'zod';
import { type ColumnDefault, SqlExpression, uuidv7 } from './defaults';
import type { SearchConfig, SearchSpec } from './search';
import type { AnyTable } from './table';

export type ReferentialAction =
	| 'cascade'
	| 'restrict'
	| 'set null'
	| 'set default'
	| 'no action';

export interface ForeignKeyOptions {
	readonly onDelete?: ReferentialAction;
	readonly onUpdate?: ReferentialAction;
	/** `false` skips the index every foreign key column gets by default. */
	readonly index?: boolean;
}

/**
 * A reference to a column of a table. `C` is the column map of its table: the
 * type identity of a table (two tables declared with identical column maps
 * share one identity). At run time it holds the table object it belongs to,
 * and an alias when a relation query re-points it at a subquery.
 */
export class ColRef<
	C = unknown,
	K extends string = string,
	T = unknown,
	Nn extends boolean = boolean,
> {
	declare readonly phantom: {
		readonly type: T;
		readonly notNull: Nn;
		readonly table: C;
	};
	constructor(
		/** The table object the column belongs to. */
		readonly table: AnyTable,
		readonly key: K,
		readonly dbName: string,
		/** Set on a generated search vector: the configuration `matches` and `rank` use. */
		readonly search: SearchConfig | undefined = undefined,
		/** A query alias standing in for the table name. */
		readonly alias: string | undefined = undefined,
	) {}
}

export interface ColumnMeta<T> {
	readonly sqlType: string;
	readonly notNull: boolean;
	readonly primaryKey: boolean;
	readonly unique: boolean;
	readonly default: ColumnDefault<T> | undefined;
	readonly dbName: string | undefined;
	readonly enumValues: readonly string[] | undefined;
	/** A stored generated column (a full-text search vector). */
	readonly generated: SearchSpec | undefined;
	readonly references:
		| {
				readonly target: () => ColRef;
				readonly options: ForeignKeyOptions;
		  }
		| undefined;
}

/**
 * A column builder. Type parameters, all phantom: `T` the data type, `Nn` not
 * null, `Hd` has a default, `Pk` primary key. Nullable and without default
 * until said otherwise.
 */
export class Column<
	T = unknown,
	Nn extends boolean = boolean,
	Hd extends boolean = boolean,
	Pk extends boolean = boolean,
	Gn extends boolean = boolean,
> {
	declare readonly phantom: {
		readonly type: T;
		readonly notNull: Nn;
		readonly hasDefault: Hd;
		readonly primaryKey: Pk;
		readonly generated: Gn;
	};

	constructor(
		readonly zod: z.ZodType<T>,
		readonly meta: ColumnMeta<T>,
	) {}

	private with(patch: Partial<ColumnMeta<T>>): ColumnMeta<T> {
		return { ...this.meta, ...patch };
	}

	notNull(): Column<T, true, Hd, Pk, Gn> {
		return new Column(this.zod, this.with({ notNull: true }));
	}

	primaryKey(): Column<T, true, Hd, true, Gn> {
		return new Column(this.zod, this.with({ primaryKey: true, notNull: true }));
	}

	unique(): Column<T, Nn, Hd, Pk, Gn> {
		return new Column(this.zod, this.with({ unique: true }));
	}

	/**
	 * A default for inserts that leave the column out: a static value, a
	 * `sqlExpr(...)` the database evaluates, or a function run in TypeScript.
	 */
	default(value: T | SqlExpression | (() => T)): Column<T, Nn, true, Pk, Gn> {
		const def: ColumnDefault<T> =
			value instanceof SqlExpression
				? { kind: 'sql', expression: value }
				: typeof value === 'function'
					? { kind: 'generate', generate: value as () => T }
					: { kind: 'value', value };
		return new Column(this.zod, this.with({ default: def }));
	}

	/** A foreign key to another table's column of the same type. */
	references(
		target: () => ColRef<unknown, string, T, boolean>,
		options: ForeignKeyOptions = {},
	): Column<T, Nn, Hd, Pk, Gn> {
		return new Column(this.zod, this.with({ references: { target, options } }));
	}

	/** Overrides the database column name (the default is snake_case of the key). */
	name(dbName: string): Column<T, Nn, Hd, Pk, Gn> {
		return new Column(this.zod, this.with({ dbName }));
	}
}

export type AnyColumn = Column<unknown, boolean, boolean, boolean, boolean>;

function make<T>(
	sqlType: string,
	schema: z.ZodType<T>,
	enumValues?: readonly string[],
): Column<T, false, false, false, false> {
	return new Column<T, false, false, false, false>(schema, {
		sqlType,
		notNull: false,
		primaryKey: false,
		unique: false,
		default: undefined,
		dbName: undefined,
		enumValues,
		generated: undefined,
		references: undefined,
	});
}

export const uuid = () => make<string>('uuid', z.uuid());
export const text = () => make<string>('text', z.string());
export const integer = () => make<number>('integer', z.int32());
export const bigint = () => make<bigint>('bigint', z.bigint());
/** Exact decimal, read and written as a string to keep its precision. */
export const numeric = () =>
	make<string>('numeric', z.string().regex(/^-?\d+(\.\d+)?$/));
export const boolean = () => make<boolean>('boolean', z.boolean());
export const timestamptz = () => make<Date>('timestamptz', z.date());

/** A text column restricted to the given values (a check constraint). */
export const enumeration = <const V extends readonly [string, ...string[]]>(
	values: V,
) => make<V[number]>('text', z.enum(values), values);

/** A jsonb column typed by a Zod schema, or by the type argument alone. */
export function jsonb<T = unknown>(schema?: z.ZodType<T>) {
	return make<T>('jsonb', schema ?? (z.unknown() as z.ZodType<T>));
}

/**
 * A stored generated `tsvector` for full-text search over text columns of the
 * same table. Never written: it is left out of inserts and updates. The
 * migration diff emits the generated column and its GIN index.
 */
export function searchVector(spec: SearchSpec) {
	return new Column<string, true, true, false, true>(z.string(), {
		sqlType: 'tsvector',
		notNull: true,
		primaryKey: false,
		unique: false,
		default: undefined,
		dbName: undefined,
		enumValues: undefined,
		generated: spec,
		references: undefined,
	});
}

/** A uuid primary key whose UUIDv7 is generated in TypeScript on insert. */
export const uuidPrimaryKey = () => uuid().primaryKey().default(uuidv7);
