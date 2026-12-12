import { UsageError } from '../errors';
import type { OutboxPort } from '../outbox';

/**
 * The part of a `@softistx/redis` queue the adapter uses (`redis.queues.<name>`
 * or `bindQueue(...)`). Typed structurally so this subpath imports nothing from
 * Redis at run time.
 */
export interface QueueLike {
	add(data: never, options: { id: string }): PromiseLike<unknown>;
}

export interface RedisQueuePortOptions {
	/** Queues by topic. A message whose topic is missing makes the send fail (and retry). */
	readonly queues: Readonly<Record<string, QueueLike>>;
}

/**
 * An outbox port that adds each message to the `@softistx/redis` queue named by
 * its topic. The outbox row id is the job id, so a re-send after a crash adds
 * the same job once.
 */
export function redisQueuePort(options: RedisQueuePortOptions): OutboxPort {
	return {
		async send(record) {
			const queue = Object.hasOwn(options.queues, record.topic)
				? options.queues[record.topic]
				: undefined;
			if (queue === undefined)
				throw new UsageError(
					`No queue is registered for topic "${record.topic}".`,
				);
			await queue.add(record.payload as never, { id: record.id });
		},
	};
}
