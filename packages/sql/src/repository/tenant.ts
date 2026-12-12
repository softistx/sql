import { UsageError } from '../errors';
import { TENANT_SETTING } from '../tenant-setting';

/** The part of a transaction that sets and reads the tenant. */
export interface TenantTx {
	setLocal(name: string, value: string | number | boolean): Promise<void>;
	query<T = Record<string, unknown>>(
		text: string,
		params?: readonly unknown[],
	): Promise<T[]>;
}

/**
 * The tenant of one transaction, shared by the `Tx` of `db.transaction` and the
 * handles of its savepoints. One transaction serves one tenant: it is read from
 * `app.tenant` once, set while unset, and a different one is refused.
 */
export class TxTenant {
	private current: Promise<string> | undefined;

	/**
	 * `tx` runs the two statements that read and set the tenant; `initial` is the
	 * tenant the transaction was opened with, when it was.
	 */
	constructor(
		private readonly tx: TenantTx,
		initial?: string,
	) {
		if (initial !== undefined) this.current = Promise.resolve(initial);
	}

	/** Forgets what was read: a rolled-back savepoint may have undone `set_config`. */
	invalidate(): void {
		this.current = undefined;
	}

	private read(): Promise<string> {
		return this.tx
			.query<{ value: string | null }>(
				'select current_setting($1, true) as value',
				[TENANT_SETTING],
			)
			.then((rows) => rows[0]?.value ?? '');
	}

	/** Makes `tenantId` the transaction's tenant, or throws `tenant-mismatch`. */
	async ensure(tenantId: string): Promise<void> {
		const before = this.current ?? this.read();
		this.current = before;
		const next = before.then(async (value) => {
			if (value === tenantId) return value;
			if (value !== '')
				throw new UsageError(
					`This transaction already serves tenant "${value}": one transaction serves one tenant, so "${tenantId}" needs its own transaction.`,
					'tenant-mismatch',
				);
			await this.tx.setLocal(TENANT_SETTING, tenantId);
			return tenantId;
		});
		// What the next call chains on: this one's result, or what was known
		// before it. A read that failed is forgotten, so the next call reads
		// again. Every promise of the chain has a handler, so none is left
		// rejected and unhandled.
		const chained = next.then(
			(value) => value,
			() => before,
		);
		this.current = chained;
		chained.catch(() => {
			if (this.current === chained) this.current = undefined;
		});
		await next;
	}
}

const tenants = new WeakMap<object, TxTenant>();

/** Binds a `Tx` to its transaction's tenant state. */
export const bindTenant = <H extends object>(host: H, state: TxTenant): H => {
	tenants.set(host, state);
	return host;
};

/** Whether `host` is a `Tx` (a transaction or a savepoint handle) rather than a db. */
export const isTransaction = (host: object): boolean => tenants.has(host);

/** What a tenant-scoped call runs on: a db, or a `Tx` (a transaction or savepoint handle). */
export interface TenantHost<X> {
	transaction<V>(fn: (tx: X) => Promise<V>): Promise<V>;
}

/**
 * Runs `fn` with `app.tenant` set to `tenantId`.
 *
 * - On a db it opens a transaction (`fn` runs inside it) and sets the tenant there.
 * - On a `Tx` the transaction's one tenant is read once and kept: unset, it is set
 *   and stays; equal, nothing happens; different, `tenant-mismatch`. `fn` then runs
 *   on the `Tx` itself, or in a savepoint when `atomic`. Nothing is restored.
 */
export async function inTenant<X extends TenantTx, R>(
	host: TenantHost<X>,
	tenantId: string,
	atomic: boolean,
	fn: (tx: X) => Promise<R>,
): Promise<R> {
	const state = tenants.get(host);
	if (state === undefined)
		return host.transaction(async (tx) => {
			await tx.setLocal(TENANT_SETTING, tenantId);
			return fn(tx);
		});
	await state.ensure(tenantId);
	// A host with a tenant state is a `Tx`, which is the `X` its callbacks get.
	return atomic ? host.transaction(fn) : fn(host as unknown as X);
}
