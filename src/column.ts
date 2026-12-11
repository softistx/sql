import { z } from "zod";

export type SqlDefault = { readonly $sql: string };
export const uuidv7 = (): SqlDefault => ({ $sql: "uuidv7()" });
export const now = (): SqlDefault => ({ $sql: "now()" });

export type Meta = { notNull: boolean; default?: unknown; primaryKey: boolean; ref?: () => ColRef<any, any, any, any>; dbName?: string };

/** Phantom-typed column builder: T data type, NN not null, HD has default. */
export class Column<T = any, NN extends boolean = boolean, HD extends boolean = boolean> {
  declare readonly $t: T;
  declare readonly $nn: NN;
  declare readonly $hd: HD;
  constructor(readonly sqlType: string, readonly zod: z.ZodType<T>, readonly meta: Meta = { notNull: false, primaryKey: false }) {}
  private next(m: Partial<Meta>): any { return new Column(this.sqlType, this.zod, { ...this.meta, ...m }); }
  notNull(): Column<T, true, HD> { return this.next({ notNull: true }); }
  default(v: T | SqlDefault): Column<T, NN, true> { return this.next({ default: v }); }
  primaryKey(): Column<T, true, HD> { return this.next({ primaryKey: true, notNull: true }); }
  references(ref: () => ColRef<any, any, T, any>): this { return this.next({ ref }); }
  name(dbName: string): this { return this.next({ dbName }); }
}
export type AnyColumn = Column<any, boolean, boolean>;

export const uuid = () => new Column<string, false, false>("uuid", z.uuid());
export const text = () => new Column<string, false, false>("text", z.string());
export const integer = () => new Column<number, false, false>("integer", z.number().int());
export const numeric = () => new Column<string, false, false>("numeric", z.string());
export const boolean = () => new Column<boolean, false, false>("boolean", z.boolean());
export const timestamptz = () => new Column<Date, false, false>("timestamptz", z.date());
export const enumCol = <const V extends readonly [string, ...string[]]>(values: V) =>
  new Column<V[number], false, false>("text", z.enum(values));
export const jsonb = <S extends z.ZodType>(schema: S) => new Column<z.output<S>, false, false>("jsonb", schema as z.ZodType<z.output<S>>);

/** A reference to a column of a table, carrying its table name, key and type. */
export class ColRef<TN extends string, K extends string, T, NN extends boolean> {
  declare readonly $t: T;
  declare readonly $nn: NN;
  constructor(readonly $table: TN, readonly $key: K, readonly $dbTable: string, readonly $dbName: string) {}
  get sql() { return `"${this.$dbTable}"."${this.$dbName}"`; }
}

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());

export type Table<N extends string, C extends Record<string, AnyColumn>> = {
  readonly $name: N;
  readonly $columns: C;
} & { readonly [K in keyof C & string]: ColRef<N, K, C[K]["$t"], C[K]["$nn"]> };
export type AnyTable = { readonly $name: string; readonly $columns: Record<string, AnyColumn> };

export function table<N extends string, C extends Record<string, AnyColumn>>(name: N, columns: C): Table<N, C> {
  const t: any = { $name: name, $columns: columns };
  for (const [k, c] of Object.entries(columns)) t[k] = new ColRef(name, k, name, c.meta.dbName ?? snake(k));
  return t;
}

export type Prettify<T> = { [K in keyof T]: T[K] } & {};
type Out<C extends AnyColumn> = C["$nn"] extends true ? C["$t"] : C["$t"] | null;
type Cols<T extends AnyTable> = T["$columns"];

export type Select<T extends AnyTable> = Prettify<{ [K in keyof Cols<T>]: Out<Cols<T>[K]> }>;
type ReqKeys<C extends Record<string, AnyColumn>> = {
  [K in keyof C]: C[K]["$nn"] extends true ? (C[K]["$hd"] extends true ? never : K) : never;
}[keyof C];
export type Insert<T extends AnyTable> = Prettify<
  { [K in ReqKeys<Cols<T>>]: Out<Cols<T>[K]> } & { [K in Exclude<keyof Cols<T>, ReqKeys<Cols<T>>>]?: Out<Cols<T>[K]> }
>;
export type Update<T extends AnyTable> = { [K in keyof Cols<T>]?: Out<Cols<T>[K]> };

type Shape<T extends AnyTable> = {
  [K in keyof Cols<T>]: Cols<T>[K]["$nn"] extends true ? z.ZodType<Cols<T>[K]["$t"]> : z.ZodNullable<z.ZodType<Cols<T>[K]["$t"]>>;
};
export function selectSchema<T extends AnyTable>(t: T): z.ZodObject<Shape<T>> {
  const shape: any = {};
  for (const [k, c] of Object.entries(t.$columns)) shape[k] = c.meta.notNull ? c.zod : c.zod.nullable();
  return z.object(shape) as any;
}
export function insertSchema<T extends AnyTable>(t: T): z.ZodType<Insert<T>> {
  const shape: any = {};
  for (const [k, c] of Object.entries(t.$columns)) {
    const base = c.meta.notNull ? c.zod : c.zod.nullable();
    shape[k] = c.meta.notNull && c.meta.default === undefined ? base : base.optional();
  }
  return z.object(shape) as any;
}
export function updateSchema<T extends AnyTable>(t: T): z.ZodType<Update<T>> {
  const shape: any = {};
  for (const [k, c] of Object.entries(t.$columns)) shape[k] = (c.meta.notNull ? c.zod : c.zod.nullable()).optional();
  return z.object(shape) as any;
}
