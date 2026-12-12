import { quote } from '../../query/context';
import { outbox } from '../table';
import type { RelayContext } from './context';
import { deliver, type Row } from './deliver';

/** One transaction: claim a batch, forward each row, mark it. Returns rows sent. */
async function cycle(
	ctx: RelayContext,
): Promise<{ claimed: number; sent: number }> {
	return ctx.db.transaction(async (tx) => {
		const table = quote(tx.names.nameOf(outbox));
		const rows = await tx.query<Row>(
			`select id, topic, key, payload, attempts from ${table}
				 where sent_at is null and failed_at is null and available_at <= now()
				 order by created_at, id
				 limit $1
				 for update skip locked`,
			[ctx.batchSize],
		);
		let sent = 0;
		for (const row of rows) if (await deliver(ctx, tx, table, row)) sent++;
		return { claimed: rows.length, sent };
	});
}

/** Drains in batches while `proceed` holds: a stop ends the loop after the batch in progress. */
export async function drain(
	ctx: RelayContext,
	proceed: () => boolean,
): Promise<number> {
	let total = 0;
	while (proceed()) {
		const { claimed, sent } = await cycle(ctx);
		total += sent;
		if (claimed < ctx.batchSize) break;
	}
	return total;
}
