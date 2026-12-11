/** Rows as the driver returns them; `count` is the affected-row count when known. */
export type ExecRows = ReadonlyArray<Record<string, unknown>> & {
	readonly count?: number | null | undefined;
};

/**
 * What a query needs to run: `Bun.SQL`, a transaction handle or a test double.
 * `text` uses `$n` placeholders, `params` are bound by the driver.
 */
export interface Executor {
	unsafe(text: string, params?: readonly unknown[]): PromiseLike<ExecRows>;
}
