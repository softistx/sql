export interface Step {
	readonly sql: string;
	/** Set on a step that can lose data or fail on existing rows: why it needs review. */
	readonly review?: string;
	/** True when the step destroys data (drop table or column, type narrowing). */
	readonly destructive: boolean;
	/** Set on a step the diff inferred (a detected table rename), for the output and the file. */
	readonly note?: string;
}

export interface Rename {
	/** Set for a column rename; absent for a table rename. */
	readonly table?: string;
	readonly from: string;
	readonly to: string;
}

export interface DiffOptions {
	readonly renames?: readonly Rename[];
}
