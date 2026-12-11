import type { NameOf } from '../query/tables';
import { type AnyTable, type ColRef, metaOf } from '../schema';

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

/** A to-one relation. `Nullable` is true when the foreign key column is nullable. */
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
export interface OneOptions<V, Nn extends boolean> {
	readonly from: ColRef<string, string, V, Nn>;
	readonly to: ColRef<string, string, V, boolean>;
}

/** `from` is the declaring table's key, `to` the foreign key on the target (or its key, with `through`). */
export interface ManyOptions {
	readonly from: ColRef;
	readonly to: ColRef;
	readonly through?: Through;
}

export interface RelationBuilders {
	one<T extends AnyTable, V, Nn extends boolean>(
		target: T,
		options: OneOptions<V, Nn>,
	): One<T, Nn extends true ? false : true>;
	many<T extends AnyTable>(target: T, options: ManyOptions): Many<T>;
}

const builders: RelationBuilders = {
	one: (target, options) => new One(target, options.from, options.to) as never,
	many: (target, options) =>
		new Many(target, options.from, options.to, options.through),
};

/** The relations declared on one table. */
export interface RelationSet<
	T extends AnyTable = AnyTable,
	R extends RelRecord = RelRecord,
> {
	readonly table: T;
	readonly rels: R;
}

/**
 * Declares the relations of a table, beside its schema:
 * `relations(orders, ({ one, many }) => ({ lines: many(orderLines, { from: orders.id, to: orderLines.orderId }) }))`.
 */
export function relations<T extends AnyTable, const R extends RelRecord>(
	table: T,
	build: (b: RelationBuilders) => R,
): RelationSet<T, R> {
	const rels = build(builders);
	const columns = metaOf(table).columns;
	for (const name of Object.keys(rels)) {
		if (name in columns) {
			throw new Error(
				`Relation "${name}" of table "${metaOf(table).name}" has the name of a column`,
			);
		}
	}
	return { table, rels };
}

type AnySet = RelationSet<AnyTable, RelRecord>;

type Fold<S extends readonly AnySet[]> = S extends readonly [
	infer H extends AnySet,
	...infer Rest extends readonly AnySet[],
]
	? { [N in NameOf<H['table']>]: H['rels'] } & Fold<Rest>
	: unknown;

/** The relations of a whole schema, by table name. */
export interface Registry<R = unknown> {
	readonly phantom: R;
	readonly byName: ReadonlyMap<string, RelRecord>;
}

/** Gathers every table's relations so `relational` can type nested `with`. */
export function defineRelations<const S extends readonly AnySet[]>(
	...sets: S
): Registry<Fold<S>> {
	const byName = new Map<string, RelRecord>();
	for (const set of sets) byName.set(metaOf(set.table).name, set.rels);
	return { byName } as unknown as Registry<Fold<S>>;
}
