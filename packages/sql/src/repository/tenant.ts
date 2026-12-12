/** The setting the tenant policies read (see `TENANT_SETTING` in the migrate subpath). */
export const TENANT_SETTING = 'app.tenant';

/** The part of a transaction that sets and reads the tenant. */
export interface TenantTx {
	setLocal(name: string, value: string | number | boolean): Promise<void>;
	query<T = Record<string, unknown>>(
		text: string,
		params?: readonly unknown[],
	): Promise<T[]>;
}

/** Transactions that sit inside another one (a `Tx` handed out by `db.transaction` or a savepoint). */
const nestedHosts = new WeakSet<object>();

/** Marks a host as living inside a transaction: a tenant it sets must be restored afterwards. */
export const markNested = <H extends object>(host: H): H => {
	nestedHosts.add(host);
	return host;
};

export const isNested = (host: object): boolean => nestedHosts.has(host);

/**
 * Runs `fn` with `app.tenant` set to `tenantId`. With `restore` (a savepoint
 * inside a caller's transaction) the previous setting is put back afterwards, so
 * a later plain statement of that transaction keeps the tenant it had. A failure
 * needs no restore: the savepoint's rollback undoes the setting.
 */
export async function withTenant<R>(
	tx: TenantTx,
	tenantId: string,
	restore: boolean,
	fn: () => Promise<R>,
): Promise<R> {
	let previous = '';
	if (restore) {
		const rows = await tx.query<{ value: string | null }>(
			'select current_setting($1, true) as value',
			[TENANT_SETTING],
		);
		previous = rows[0]?.value ?? '';
	}
	await tx.setLocal(TENANT_SETTING, tenantId);
	const result = await fn();
	if (restore) await tx.setLocal(TENANT_SETTING, previous);
	return result;
}
