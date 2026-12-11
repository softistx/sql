import type { ColRef } from './column';
import type { SqlExpression } from './defaults';

export interface IndexDefinition {
	readonly name: string | undefined;
	readonly columns: readonly ColRef[];
	readonly unique: boolean;
	readonly where: SqlExpression | undefined;
	/** The access method (`gin`, `gist`, `brin`…); `btree` when absent. */
	readonly method: string | undefined;
}

/** An index over one or more columns; `.unique()` and `.where()` refine it. */
export class IndexBuilder implements IndexDefinition {
	constructor(
		readonly columns: readonly ColRef[],
		readonly name: string | undefined = undefined,
		readonly unique: boolean = false,
		readonly where: SqlExpression | undefined = undefined,
		readonly method: string | undefined = undefined,
	) {}

	isUnique(): IndexBuilder {
		return new IndexBuilder(
			this.columns,
			this.name,
			true,
			this.where,
			this.method,
		);
	}

	/** Makes it a partial index: only the rows matching the predicate. */
	filter(predicate: SqlExpression): IndexBuilder {
		return new IndexBuilder(
			this.columns,
			this.name,
			this.unique,
			predicate,
			this.method,
		);
	}

	named(name: string): IndexBuilder {
		return new IndexBuilder(
			this.columns,
			name,
			this.unique,
			this.where,
			this.method,
		);
	}

	/** The access method: `gin` for a jsonb column or a search vector. */
	using(method: 'btree' | 'hash' | 'gin' | 'gist' | 'brin'): IndexBuilder {
		return new IndexBuilder(
			this.columns,
			this.name,
			this.unique,
			this.where,
			method,
		);
	}
}

export const index = (...columns: readonly [ColRef, ...ColRef[]]) =>
	new IndexBuilder(columns);

/** A unique index (a unique constraint) over one or more columns. */
export const unique = (...columns: readonly [ColRef, ...ColRef[]]) =>
	new IndexBuilder(columns).isUnique();
