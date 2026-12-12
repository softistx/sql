import { UsageError } from '../../errors';
import type { ParamCtx } from '../context';
import type { Expr } from '../expr';

export function writeWhere(
	conditions: readonly Expr[],
	all: boolean,
	verb: string,
	ctx: ParamCtx,
): string {
	const narrowing = conditions.filter((c) => !c.matchesAll);
	if (narrowing.length === 0) {
		if (!all)
			throw new UsageError(
				`${verb} without where would touch every row: add where(...) or everyRow()`,
			);
		return '';
	}
	return ` where ${narrowing.map((c) => `(${c.build(ctx)})`).join(' and ')}`;
}

export interface Filtered {
	readonly conditions: readonly Expr[];
	readonly everyRow: boolean;
}
