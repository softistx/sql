import type { Tx } from '../../connection';
import type { SchemaShape } from '../../query/identity';
import type { RelayContext } from './context';
import type { OutboxRecord } from './types';

/** A row as the claim query returns it. */
export interface Row {
	id: string;
	topic: string;
	key: string | null;
	payload: unknown;
	attempts: number;
}

/** Parks the row after too many failures, else schedules its retry with backoff. */
async function fail(
	ctx: RelayContext,
	tx: Tx<SchemaShape>,
	table: string,
	row: Row,
	error: unknown,
): Promise<void> {
	const attempts = row.attempts + 1;
	const message = error instanceof Error ? error.message : String(error);
	if (attempts >= ctx.maxAttempts) {
		await tx.query(
			`update ${table} set attempts = $2, failed_at = now(), last_error = $3 where id = $1`,
			[row.id, attempts, message],
		);
	} else {
		const delay = Math.min(ctx.maxMs, ctx.baseMs * 2 ** (attempts - 1));
		await tx.query(
			`update ${table} set attempts = $2, last_error = $3,
							 available_at = now() + ($4::int * interval '1 millisecond') where id = $1`,
			[row.id, attempts, message, delay],
		);
	}
}

/** Forwards one claimed row to the port and marks it. Returns whether it was sent. */
export async function deliver(
	ctx: RelayContext,
	tx: Tx<SchemaShape>,
	table: string,
	row: Row,
): Promise<boolean> {
	const record: OutboxRecord = {
		id: row.id,
		topic: row.topic,
		key: row.key,
		payload: row.payload,
		attempts: row.attempts,
	};
	try {
		await ctx.port.send(record);
		await tx.query(`update ${table} set sent_at = now() where id = $1`, [
			row.id,
		]);
		return true;
	} catch (error) {
		ctx.report(error, record);
		await fail(ctx, tx, table, row, error);
		return false;
	}
}
