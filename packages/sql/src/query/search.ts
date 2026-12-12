import { z } from 'zod';
import { UsageError } from '../errors';
import type { ColRef } from '../schema';
import { UNACCENT_FUNCTION } from '../schema/search';
import { type ParamCtx, qualified } from './context';
import { Computed } from './expr';

function tsquery(column: ColRef, text: string, ctx: ParamCtx): string {
	const config = column.search;
	if (config === undefined)
		throw new UsageError(
			`Column "${column.key}" is not a searchVector() column.`,
		);
	const param = `${ctx.push(text)}::text`;
	const body = config.unaccent ? `${UNACCENT_FUNCTION}(${param})` : param;
	return `websearch_to_tsquery('${config.language}'::regconfig, ${body})`;
}

/**
 * `vector @@ websearch_to_tsquery(…)`: the vector matches a user's search text
 * (quoted phrases, `or`, `-exclusion`; never a syntax error). The language and
 * accent folding are those the vector was declared with.
 */
export function matches(column: ColRef, text: string): Computed<boolean> {
	return new Computed(
		(ctx) => `${qualified(column, ctx)} @@ ${tsquery(column, text, ctx)}`,
		() => z.boolean(),
	);
}

/** `ts_rank(vector, query)`: how well the vector matches, higher first. */
export function rank(column: ColRef, text: string): Computed<number> {
	return new Computed(
		(ctx) =>
			`ts_rank(${qualified(column, ctx)}, ${tsquery(column, text, ctx)})::float8`,
		() => z.number(),
	);
}
