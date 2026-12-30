import { UsageError } from '../errors';
import {
	type AnyTable,
	type ColRef,
	type ColumnsOf,
	describeTable,
	metaOf,
	type PlainTable,
	type PrimaryKeys,
	relationSetTag,
} from '../schema';
import { refuseAlias } from '../schema/alias';

/** The columns that join a join table to both sides of a many-to-many. */
export interface Through {
	/** Column of the join table that points at the declaring table. */
	readonly from: ColRef;
	/** Column of the join table that points at the target table. */
	readonly to: ColRef;
}

export interface RelationDef {
	readonly kind: 'one' | 'many';
	readonly target: AnyTable;
	readonly from: ColRef;
	readonly to: ColRef;
	readonly through: Through | undefined;
}

/** A to-one relation. `Nullable` is false only when the target row is guaranteed (see `RelationBuilders.one`). */
export class One<
	T extends AnyTable = AnyTable,
	Nullable extends boolean = boolean,
> {
	declare readonly phantom: { readonly nullable: Nullable };
	readonly def: RelationDef;
	constructor(
		readonly target: T,
		from: ColRef,
		to: ColRef,
	) {
		this.def = { kind: 'one', target, from, to, through: undefined };
	}
}

/** A to-many relation: an inverse foreign key, or a many-to-many through a join table. */
export class Many<T extends AnyTable = AnyTable> {
	declare readonly phantom: { readonly many: true };
	readonly def: RelationDef;
	constructor(
		readonly target: T,
		from: ColRef,
		to: ColRef,
		through: Through | undefined,
	) {
		this.def = { kind: 'many', target, from, to, through };
	}
}

export type AnyRel = One<AnyTable, boolean> | Many<AnyTable>;
export type RelRecord = Readonly<Record<string, AnyRel>>;

/** `from` is the foreign key on the declaring table, `to` the column it points at. */
export interface OneOptions<V, Nn extends boolean, K extends string = string> {
	readonly from: ColRef<unknown, string, V, Nn>;
	readonly to: ColRef<unknown, K, V, boolean>;
}

/** `from` is the declaring table's key, `to` the foreign key on the target (or its key, with `through`). */
export interface ManyOptions {
	readonly from: ColRef;
	readonly to: ColRef;
	readonly through?: Through;
}

/** A table with `softDelete: true` (or a hand-declared `deletedAt`) can hide a row the key points at. */
type HidesRows<T extends AnyTable> = 'deletedAt' extends keyof ColumnsOf<T>
	? true
	: false;

/** `to` is the whole primary key of the target: the relation follows the foreign key (belongs-to). */
type FollowsKey<T extends AnyTable, K extends string> = [
	PrimaryKeys<ColumnsOf<T>>,
] extends [K]
	? [K] extends [PrimaryKeys<ColumnsOf<T>>]
		? true
		: false
	: false;

/**
 * Whether a `one` can come back `null`: unless the foreign key is not null,
 * follows the target's primary key and the target has no soft delete, where
 * the foreign key guarantees the row.
 */
export type OneNullable<
	T extends AnyTable,
	K extends string,
	Nn extends boolean,
> = Nn extends true
	? FollowsKey<T, K> extends true
		? HidesRows<T>
		: true
	: true;

export interface RelationBuilders {
	one<T extends PlainTable, V, Nn extends boolean, K extends string>(
		target: T,
		options: OneOptions<V, Nn, K>,
	): One<T, OneNullable<T, K, Nn>>;
	many<T extends PlainTable>(target: T, options: ManyOptions): Many<T>;
}

const builders: RelationBuilders = {
	one: (target, options) => {
		refuseAlias(target, 'one');
		return new One(target, options.from, options.to) as never;
	},
	many: (target, options) => {
		refuseAlias(target, 'many');
		return new Many(target, options.from, options.to, options.through);
	},
};

/** The relations declared on one table. */
export interface RelationSet<
	T extends AnyTable = AnyTable,
	R extends RelRecord = RelRecord,
> {
	readonly [relationSetTag]: true;
	readonly table: T;
	readonly rels: R;
}

/**
 * Declares the relations of a table, beside its schema:
 * `relations(orders, ({ one, many }) => ({ lines: many(orderLines, { from: orders.id, to: orderLines.orderId }) }))`.
 * Export the result from the schema module: the db finds it there.
 */
export function relations<T extends PlainTable, const R extends RelRecord>(
	table: T,
	build: (b: RelationBuilders) => R,
): RelationSet<T, R> {
	refuseAlias(table, 'relations');
	const rels = build(builders);
	const columns = metaOf(table).columns;
	for (const name of Object.keys(rels)) {
		if (name in columns) {
			throw new UsageError(
				`Relation "${name}" of table ${describeTable(table)} has the name of a column`,
			);
		}
	}
	return { [relationSetTag]: true, table, rels };
}
