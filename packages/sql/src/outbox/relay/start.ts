import type { RelayContext } from './context';
import { wake } from './schedule';

/** Starts listening and polling. Idempotent. */
export function start(ctx: RelayContext): Promise<void> {
	const s = ctx.state;
	if (s.running) return Promise.resolve();
	if (s.starting) return s.starting;
	const mine = ++s.epoch;
	s.starting = (async () => {
		const off = await ctx.options.listener?.(ctx.channel, () => wake(ctx));
		if (s.epoch !== mine) {
			await off?.().catch(() => undefined);
			return;
		}
		s.unlisten = off;
		s.running = true;
		wake(ctx);
	})().finally(() => {
		s.starting = undefined;
	});
	return s.starting;
}
