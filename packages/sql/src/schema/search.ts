import { UsageError } from '../errors';
export type SearchWeight = 'A' | 'B' | 'C' | 'D';

/** One source column of a search vector, by its key in the table. */
export interface SearchSource {
	readonly column: string;
	/** `A` ranks highest; unweighted sources count as `D`. */
	readonly weight?: SearchWeight;
}

/** What `searchVector()` takes. */
export interface SearchSpec {
	/** Text columns (by key) the vector indexes, optionally weighted. */
	readonly from: readonly (string | SearchSource)[];
	/** A PostgreSQL text search configuration: `'french'`, `'english'`, `'simple'`… */
	readonly language: string;
	/** Strips accents before indexing and querying (the `unaccent` extension). */
	readonly unaccent?: boolean;
}

/** What a column reference of a search vector remembers for `matches` and `rank`. */
export interface SearchConfig {
	readonly language: string;
	readonly unaccent: boolean;
}

/** The immutable wrapper generated columns call: `unaccent` itself is not immutable. */
export const UNACCENT_FUNCTION = 'softistx_unaccent';

const LANGUAGE = /^[a-z_][a-z0-9_]*$/;

/** Checks a spec and returns its normalised sources. */
export function normalizeSearch(
	spec: SearchSpec,
	table: string,
	known: (key: string) => boolean,
): readonly { column: string; weight: SearchWeight | undefined }[] {
	if (!LANGUAGE.test(spec.language))
		throw new UsageError(
			`Search language "${spec.language}" of ${table} is not a configuration name.`,
		);
	if (spec.from.length === 0)
		throw new UsageError(`A search vector of ${table} needs a source column.`);
	return spec.from.map((source) => {
		const column = typeof source === 'string' ? source : source.column;
		if (!known(column))
			throw new UsageError(
				`Search source "${column}" of ${table} is not a column of the table.`,
			);
		return {
			column,
			weight: typeof source === 'string' ? undefined : source.weight,
		};
	});
}
