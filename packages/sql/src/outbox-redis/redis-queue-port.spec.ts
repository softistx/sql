import { describe, expect, test } from 'bun:test';
import { bindQueue, defineQueue } from '@softistx/redis';
import type { RedisClient } from 'bun';
import { z } from 'zod';
import type { OutboxRecord } from '../outbox';
import { type QueueLike, redisQueuePort } from './index';

const mails = defineQueue({
	name: 'mails',
	schema: z.object({ to: z.string() }),
});

/** Compile-time only: a real `@softistx/redis` queue is assignable to `QueueLike`. */
export function realQueueMatches(client: RedisClient): QueueLike {
	return bindQueue(client, mails);
}

const record = (topic: string, id = 'row-1'): OutboxRecord => ({
	id,
	topic,
	key: null,
	payload: { to: 'x' },
	attempts: 0,
});

describe('redisQueuePort', () => {
	test('adds the payload to the topic queue with the row id as job id', async () => {
		const added: Array<{ data: unknown; id: string }> = [];
		const port = redisQueuePort({
			queues: {
				mails: {
					async add(data, options) {
						added.push({ data, id: options.id });
					},
				},
			},
		});
		await port.send(record('mails'));
		expect(added).toEqual([{ data: { to: 'x' }, id: 'row-1' }]);
	});

	test('a topic without a queue throws, so the relay retries', async () => {
		const port = redisQueuePort({ queues: {} });
		await expect(port.send(record('nope'))).rejects.toThrow('nope');
	});

	test('a topic named like an Object.prototype member is not a queue', async () => {
		const port = redisQueuePort({ queues: {} });
		await expect(port.send(record('toString'))).rejects.toThrow(
			'No queue is registered',
		);
		await expect(port.send(record('constructor'))).rejects.toThrow(
			'No queue is registered',
		);
	});
});
