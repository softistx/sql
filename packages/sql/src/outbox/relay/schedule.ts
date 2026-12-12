import { purgeSent } from '../purge';
import { drain } from './claim';
import type { RelayContext } from './context';

export const purge = async (
	ctx: RelayContext,
	proceed?: () => boolean,
): Promise<number> => {
	if (ctx.purgeAfterMs === false) return 0;
	return purgeSent({
		db: ctx.db,
		olderThanMs: ctx.purgeAfterMs,
		batchSize: ctx.purgeBatchSize,
		proceed,
	});
};

/** Purges when the interval has passed; a failure is reported, never thrown. */
async function purgeIfDue(ctx: RelayContext): Promise<void> {
	const s = ctx.state;
	if (
		ctx.purgeAfterMs === false ||
		Date.now() - s.lastPurge < ctx.purgeIntervalMs
	)
		return;
	s.lastPurge = Date.now();
	try {
		await purge(ctx, () => s.running);
	} catch (error) {
		ctx.report(error);
	}
}

function schedule(ctx: RelayContext, delay: number): void {
	const s = ctx.state;
	if (!s.running) return;
	clearTimeout(s.timer);
	s.timer = setTimeout(() => wake(ctx), delay);
}

/** Runs one drain at a time; a wake during a drain asks for one more. */
export function wake(ctx: RelayContext): void {
	const s = ctx.state;
	if (!s.running) return;
	s.pending = true;
	s.current = s.current.then(async () => {
		while (s.running && s.pending) {
			s.pending = false;
			try {
				await drain(ctx, () => s.running);
			} catch (error) {
				ctx.report(error);
			}
		}
		await purgeIfDue(ctx);
		schedule(ctx, ctx.pollMs);
	});
}
