export interface ColumnSnapshot {
	readonly name: string;
	readonly type: string;
	readonly notNull: boolean;
	/** SQL text of the database default; absent when the default is generated in TypeScript. */
	readonly default?: string;
	/** SQL of a stored generated column's expression. */
	readonly generated?: string;
}

export interface UniqueSnapshot {
	readonly name: string;
	readonly columns: readonly string[];
}

export interface IndexSnapshot {
	readonly name: string;
	readonly columns: readonly string[];
	readonly unique: boolean;
	readonly where?: string;
	/** The access method when not btree (`gin`…). */
	readonly method?: string;
}

export interface ForeignKeySnapshot {
	readonly name: string;
	readonly columns: readonly string[];
	readonly refTable: string;
	readonly refColumns: readonly string[];
	readonly onDelete: string;
	readonly onUpdate: string;
}

export interface CheckSnapshot {
	readonly name: string;
	readonly expression: string;
}

/** Row-level security on a tenant column: rows are visible when it equals `app.tenant`. */
export interface RowSecuritySnapshot {
	readonly column: string;
	/** The SQL type of the column, the policy casts the setting to it. */
	readonly type: string;
}

export interface TableSnapshot {
	readonly name: string;
	readonly columns: readonly ColumnSnapshot[];
	readonly primaryKey: readonly string[];
	readonly uniques: readonly UniqueSnapshot[];
	readonly indexes: readonly IndexSnapshot[];
	readonly foreignKeys: readonly ForeignKeySnapshot[];
	readonly checks: readonly CheckSnapshot[];
	/** Present for a tenant table; absent in snapshots written before. */
	readonly rowSecurity?: RowSecuritySnapshot;
}

/** A JSON description of the schema: what the last migration left in the database. */
export interface Snapshot {
	readonly version: 1;
	readonly tables: readonly TableSnapshot[];
	/** Database features the tables need, e.g. `unaccent`; absent when none. */
	readonly features?: readonly SnapshotFeature[];
}

export type SnapshotFeature = 'unaccent' | 'tenant-guard';

export const emptySnapshot: Snapshot = { version: 1, tables: [] };
