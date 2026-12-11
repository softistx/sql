import type { Executor } from '../connection/types';
import {
	and,
	type Expr,
	eq,
	inArray,
	isNotNull,
	isNull,
	update,
} from '../query';
import { type AnyTable, type ColRef, metaOf } from '../schema';
import { type Facts, factsOf, touch } from './facts';

export interface Child {
	readonly table: AnyTable;
	readonly facts: Facts;
	/** The foreign key column pointing at the parent. */
	readonly fk: string;
}

/** Soft-delete tables of `schema` with a cascading foreign key to `parent`. */
export function childrenOf(
	parent: AnyTable,
	schema: readonly AnyTable[],
): Child[] {
	const parentDb = metaOf(parent).dbName;
	const out: Child[] = [];
	for (const table of schema) {
		const facts = factsOf(table);
		if (!facts.softDelete) continue;
		for (const [key, column] of Object.entries(metaOf(table).columns)) {
			const ref = column.meta.references;
			if (
				ref !== undefined &&
				ref.options.onDelete === 'cascade' &&
				ref.target().dbTable === parentDb
			)
				out.push({ table, facts, fk: key });
		}
	}
	return out;
}

const chunks = <V>(list: readonly V[], size: number): V[][] => {
	const out: V[][] = [];
	for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
	return out;
};

export interface CascadeContext {
	readonly ex: Executor;
	readonly schema: readonly AnyTable[];
	readonly actor: string | undefined;
	readonly tenantId: string | undefined;
	readonly at: Date;
}

/**
 * Soft-deletes (`restore: false`) or restores (`restore: true`) the rows that
 * reference `ids` through a cascading key, then theirs, and so on. A restore
 * brings back only the children deleted at `ctx.at`, the instant of the
 * parent's deletion.
 */
export async function cascade(
	ctx: CascadeContext,
	parent: AnyTable,
	ids: readonly unknown[],
	restore: boolean,
): Promise<void> {
	if (ids.length === 0) return;
	for (const child of childrenOf(parent, ctx.schema)) {
		const f = child.facts;
		const deletedAt = f.ref('deletedAt');
		const fk = f.ref(child.fk);
		const pk = f.ref(f.pk);
		const tenant: Expr | undefined =
			f.tenant !== undefined && ctx.tenantId !== undefined
				? eq(f.ref(f.tenant), ctx.tenantId)
				: undefined;
		const found: unknown[] = [];
		for (const part of chunks(ids, 5000)) {
			const set: Record<string, unknown> = restore
				? { deletedAt: null, deletedBy: null }
				: {
						deletedAt: ctx.at,
						...(ctx.actor === undefined ? {} : { deletedBy: ctx.actor }),
					};
			Object.assign(set, touch(f, ctx.actor, ctx.at));
			const rows = await update(child.table)
				.set(set as never)
				.where(
					and(
						inArray(fk, part as never[]),
						restore ? eq(deletedAt, ctx.at) : isNull(deletedAt),
						restore ? isNotNull(deletedAt) : undefined,
						tenant,
					),
				)
				.returning({ id: pk as ColRef })
				.run(ctx.ex);
			for (const row of rows) found.push((row as { id: unknown }).id);
		}
		// Rows already marked no longer match, so a self-referencing tree ends.
		await cascade(ctx, child.table, found, restore);
	}
}
