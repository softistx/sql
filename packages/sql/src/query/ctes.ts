import type { AnyTable } from '../schema';
import { aliasOf } from '../schema/alias';
import { type ParamCtx, quote } from './context';

/** A registered common table expression: its name, body and the tables its body reads. */
export interface CteDef {
	readonly name: string;
	readonly body: (ctx: ParamCtx) => string;
	readonly uses: readonly AnyTable[];
}

const registry = new WeakMap<object, CteDef>();

export const registerCte = (t: AnyTable, def: CteDef): void => {
	registry.set(t, def);
};

/** The CTEs the given tables need, dependencies first, each once. */
export function collectCtes(tables: readonly AnyTable[]): CteDef[] {
	const out: CteDef[] = [];
	const seen = new Set<CteDef>();
	const visit = (t: AnyTable): void => {
		const def = registry.get(aliasOf(t)?.source ?? t);
		if (!def || seen.has(def)) return;
		seen.add(def);
		for (const used of def.uses) visit(used);
		out.push(def);
	};
	for (const t of tables) visit(t);
	return out;
}

/** `with "a" as (…), "b" as (…) `, or nothing. */
export function writeWith(defs: readonly CteDef[], ctx: ParamCtx): string {
	if (defs.length === 0) return '';
	return `with ${defs.map((d) => `${quote(d.name)} as (${d.body(ctx)})`).join(', ')} `;
}
