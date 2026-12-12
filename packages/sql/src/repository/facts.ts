import { UsageError } from '../errors';
import { Expr } from '../query';
import { type AnyTable, type ColRef, metaOf } from '../schema';

/** A fragment of SQL written as is (no parameter): `"version" + 1`. */
export class Raw extends Expr {
	constructor(private readonly text: string) {
		super();
	}
	build(): string {
		return this.text;
	}
}

export interface Facts {
	readonly name: string;
	readonly pk: string;
	readonly tenant: string | undefined;
	readonly softDelete: boolean;
	readonly timestamps: boolean;
	readonly actors: boolean;
	readonly versioned: boolean;
	ref(key: string): ColRef;
}

export function factsOf(t: AnyTable, name: string): Facts {
	const meta = metaOf(t);
	const pks = Object.entries(meta.columns)
		.filter(([, c]) => c.meta.primaryKey)
		.map(([key]) => key);
	const [pk] = pks;
	if (pks.length !== 1 || pk === undefined)
		throw new UsageError(
			`${name}: repositories need exactly one primary key column`,
		);
	return {
		name,
		pk,
		tenant: meta.tenant,
		softDelete: meta.softDelete,
		timestamps: meta.timestamps,
		actors: meta.actors,
		versioned: meta.versioned,
		ref(key) {
			const ref = (t as unknown as Record<string, ColRef | undefined>)[key];
			if (!ref) throw new UsageError(`"${key}" is not a column of ${name}`);
			return ref;
		},
	};
}

/** The keys a repository manages: a patch may not set them. */
export function managedKeys(f: Facts): string[] {
	return [
		f.pk,
		...(f.tenant === undefined ? [] : [f.tenant]),
		...(f.softDelete ? ['deletedAt', 'deletedBy'] : []),
		...(f.timestamps ? ['createdAt', 'updatedAt'] : []),
		...(f.actors ? ['createdBy', 'updatedBy'] : []),
		...(f.versioned ? ['version'] : []),
	];
}

/** What every write stamps: updatedAt, updatedBy and the next version. */
export function touch(
	f: Facts,
	actor: string | undefined,
	at: Date,
): Record<string, unknown> {
	const set: Record<string, unknown> = {};
	if (f.timestamps) set['updatedAt'] = at;
	if (f.actors && actor !== undefined) set['updatedBy'] = actor;
	if (f.versioned) set['version'] = new Raw('"version" + 1');
	return set;
}
