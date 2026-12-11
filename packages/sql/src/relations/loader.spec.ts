import { describe, expect, test } from 'bun:test';
import type { Executor } from '../connection/types';
import { lines, orders } from './fixtures';
import { createLoader } from './loader';

const UUID = '018f0000-0000-7000-8000-00000000000';

function recorder(
	rows: (text: string, params: readonly unknown[]) => Record<string, unknown>[],
) {
	const calls: { text: string; params: readonly unknown[] }[] = [];
	const executor: Executor = {
		query: async <T>(text: string, params: readonly unknown[] = []) => {
			calls.push({ text, params });
			return rows(text, params) as unknown as T[];
		},
	};
	return { calls, executor };
}

const line = (id: string, orderId: string) => ({
	id: `${UUID}${id}`,
	orderId: `${UUID}${orderId}`,
	productId: `${UUID}9`,
	quantity: 1,
});

describe('createLoader', () => {
	test('lookups of one tick share one IN statement and duplicates collapse', async () => {
		const { executor, calls } = recorder(() => [
			line('1', '1'),
			line('2', '1'),
			line('3', '2'),
		]);
		const loader = createLoader(executor, lines, lines.orderId);
		const [a, b, a2, none] = await Promise.all([
			loader.loadAll(`${UUID}1`),
			loader.loadAll(`${UUID}2`),
			loader.loadAll(`${UUID}1`),
			loader.loadAll(`${UUID}3`),
		]);
		expect(calls).toHaveLength(1);
		expect(calls[0]?.text).toContain('in ($1, $2, $3)');
		expect(calls[0]?.params).toEqual([`${UUID}1`, `${UUID}2`, `${UUID}3`]);
		expect(a).toHaveLength(2);
		expect(b).toHaveLength(1);
		expect(a2).toBe(a);
		expect(none).toEqual([]);
	});

	test('load returns the first row or undefined; a later tick is a new batch; results are cached', async () => {
		const { executor, calls } = recorder(() => [line('1', '1')]);
		const loader = createLoader(executor, lines, lines.id);
		expect((await loader.load(`${UUID}1`))?.quantity).toBe(1);
		await loader.load(`${UUID}1`);
		expect(calls).toHaveLength(1);
		loader.clear();
		await loader.load(`${UUID}1`);
		expect(calls).toHaveLength(2);
	});

	test('the tenant scope is in the statement and the cache key', async () => {
		let tenant = 'a';
		const { executor, calls } = recorder(() => []);
		const loader = createLoader(executor, orders, orders.customerId, {
			scope: { column: orders.number, value: () => tenant },
		});
		await loader.loadAll(`${UUID}1`);
		tenant = 'b';
		await loader.loadAll(`${UUID}1`);
		expect(calls).toHaveLength(2);
		expect(calls[0]?.text).toContain('"order_headers"."number" = $2');
		expect(calls[0]?.params[1]).toBe('a');
		expect(calls[1]?.params[1]).toBe('b');
	});

	test('different scopes in one tick are separate statements', async () => {
		let tenant = 'a';
		const { executor, calls } = recorder(() => []);
		const loader = createLoader(executor, orders, orders.customerId, {
			scope: { column: orders.number, value: () => tenant },
		});
		const first = loader.loadAll(`${UUID}1`);
		tenant = 'b';
		const second = loader.loadAll(`${UUID}1`);
		await Promise.all([first, second]);
		expect(calls).toHaveLength(2);
	});

	test('a failing statement rejects every waiting lookup and is not cached', async () => {
		let fail = true;
		const { executor } = recorder(() => {
			if (fail) throw new Error('boom');
			return [];
		});
		const loader = createLoader(executor, lines, lines.id);
		await expect(loader.load(`${UUID}1`)).rejects.toThrow('boom');
		fail = false;
		expect(await loader.load(`${UUID}1`)).toBeUndefined();
	});
});
