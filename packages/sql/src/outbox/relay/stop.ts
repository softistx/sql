import type { RelayContext } from './context';

/** Stops waking, waits for the cycle in progress, unsubscribes. */
export async function stop(ctx: RelayContext): Promise<void> {
	const s = ctx.state;
	s.epoch++;
	s.running = false;
	clearTimeout(s.timer);
	await s.starting?.catch(() => undefined);
	const off = s.unlisten;
	s.unlisten = undefined;
	await off?.().catch(() => undefined);
	await s.current;
}
