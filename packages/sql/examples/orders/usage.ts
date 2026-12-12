import {
	and,
	count,
	createDb,
	eq,
	excluded,
	gt,
	type Insert,
	insertSchema,
	isSqlError,
	jsonContains,
	jsonPath,
	jsonText,
	type Row,
	rank,
	sum,
	type Update,
} from '@softistx/sql';
import { createOutboxRelay, enqueue, pgListener } from '@softistx/sql/outbox';
import { telemetryInstrument } from '@softistx/sql/telemetry';
import * as schema from './schema';
import { customers, orderLines, orders, products } from './schema';

// ── 2. Inferred types and Zod ────────────────────────────────────────────

export type OrderRow = Row<typeof orders>;
export type NewOrder = Insert<typeof orders>;
export type OrderPatch = Update<typeof orders>;

export function parseNewCustomer(input: unknown) {
	return insertSchema(customers).parse(input); // throws a ZodError listing each field
}

// ── 3. Connection, transaction, errors ───────────────────────────────────

// db.ts — the db knows the schema: table names, relations, repositories.
export const db = createDb({
	url: process.env['DATABASE_URL'] ?? '',
	schema,
	instrument: telemetryInstrument({
		slowQuery: { thresholdMs: 250, log: console.warn },
	}),
});

export async function confirmOrder(orderId: string, tenantId: string) {
	return db.transaction(
		async (tx) => {
			await tx.setLocal('app.tenant', tenantId);
			const [order] = await tx
				.update(orders)
				.set({ status: 'confirmed', placedAt: new Date() })
				.where(and(eq(orders.id, orderId), eq(orders.status, 'draft')))
				.returning({ id: orders.id, number: orders.number });
			if (!order) return null;
			await enqueue(tx, {
				topic: 'order-confirmed',
				payload: { orderId: order.id, number: order.number },
				key: order.id,
			});
			return order;
		},
		{ isolation: 'serializable', retry: true },
	);
}

export async function addCustomer(input: Insert<typeof customers>) {
	try {
		return await db.insert(customers).values(input).returning().first();
	} catch (error) {
		if (isSqlError(error, 'unique-violation')) return null; // e-mail taken
		throw error;
	}
}

// ── 4. Query builder ─────────────────────────────────────────────────────

export function bigOrders(min: string) {
	return db
		.select({
			number: orders.number,
			status: orders.status,
			customer: customers.name,
			city: jsonPath(customers.profile, ['address', 'city']),
		})
		.from(orders)
		.innerJoin(customers, eq(orders.customerId, customers.id))
		.where(and(gt(orders.total, min), eq(orders.status, 'paid')))
		.orderBy(orders.total, 'desc')
		.limit(20);
}

export function revenueByCustomer() {
	return db
		.select({
			customerId: orders.customerId,
			orders: count(),
			revenue: sum(orders.total),
		})
		.from(orders)
		.where(eq(orders.status, 'paid'))
		.groupBy(orders.customerId);
}

export function proCustomers() {
	return db
		.select({ name: customers.name, plan: jsonText(customers.profile, 'plan') })
		.from(customers)
		.where(jsonContains(customers.profile, { plan: 'pro' }));
}

export function searchProducts(q: string) {
	return db
		.select({ name: products.name, score: rank(products.search, q) })
		.from(products)
		.search(products.search, q)
		.limit(10);
}

export function upsertProduct(
	organisationId: string,
	sku: string,
	name: string,
) {
	return db
		.insert(products)
		.values({ organisationId, sku, name })
		.onConflictDoUpdate({
			target: [products.organisationId, products.sku],
			set: { name: excluded(products.name) },
		})
		.returning({ id: products.id });
}

export function lowStock(threshold: number) {
	return db.sql<{ sku: string; stock: number }>`
		select ${products.sku} as sku, ${products.stock} as stock
		from ${products}
		where ${products.stock} < ${threshold}
		order by ${products.stock}`;
}

// ── 5. Repositories ──────────────────────────────────────────────────────

export async function repositoryTour(organisationId: string, userId: string) {
	const repo = db.repository(customers).scoped(organisationId, userId);

	const ada = await repo.insert({
		name: 'Ada',
		email: 'ada@example.com',
		profile: {
			plan: 'pro',
			address: { street: '1 rue X', city: 'Douala', country: 'CM' },
			tags: [],
		},
	});
	const renamed = await repo.update(
		ada.id,
		{ name: 'Ada L.' },
		{ expectedVersion: ada.version },
	);
	if (!renamed) return [];
	await repo.softDelete(renamed.id);
	await repo.restore(renamed.id);

	const page = await repo.connection({ first: 20, orderBy: [['name', 'asc']] });
	return page.edges.map((e) => e.node.name);
}

// ── 6. Relations ─────────────────────────────────────────────────────────

export async function orderWithLines() {
	const rows = await db.find(orders, {
		where: eq(orders.status, 'paid'),
		with: { customer: true, lines: { with: { product: true }, limit: 50 } },
		limit: 10,
	});
	return rows.map((o) => ({
		number: o.number,
		customer: o.customer?.name,
		skus: o.lines.map((l) => l.product?.sku),
	}));
}

export function linesLoader(tenantId: string) {
	return db.loader(orderLines, orderLines.orderId, {
		scope: { column: orderLines.organisationId, value: () => tenantId },
	});
}

// ── 7. Outbox relay ──────────────────────────────────────────────────────

export function startRelay(
	queues: Record<
		string,
		{ add(data: unknown, opts: { id: string }): Promise<unknown> }
	>,
) {
	return createOutboxRelay({
		db,
		port: {
			send: async (record) => {
				const queue = queues[record.topic];
				if (!queue) throw new Error(`no queue for ${record.topic}`);
				await queue.add(record.payload, { id: record.id });
			},
		},
		listener: pgListener(process.env['DATABASE_URL'] ?? ''),
	});
}
