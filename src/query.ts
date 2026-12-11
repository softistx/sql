import { ColRef, type AnyTable, type Insert, type Prettify, type Select, type Update } from "./column.ts";

type AnyRef = ColRef<any, any, any, any>;
export class Cond { constructor(readonly text: string, readonly params: unknown[] = []) {} }

const bind = (c: AnyRef, op: string, v: unknown): Cond =>
  v instanceof ColRef ? new Cond(`${c.sql} ${op} ${v.sql}`) : new Cond(`${c.sql} ${op} $?`, [v]);
export const eq = <T>(c: ColRef<any, any, T, any>, v: T | ColRef<any, any, T, any>) => bind(c, "=", v);
export const ne = <T>(c: ColRef<any, any, T, any>, v: T | ColRef<any, any, T, any>) => bind(c, "<>", v);
export const gt = <T>(c: ColRef<any, any, T, any>, v: T) => bind(c, ">", v);
export const lt = <T>(c: ColRef<any, any, T, any>, v: T) => bind(c, "<", v);
export const like = (c: ColRef<any, any, string, any>, v: string) => bind(c, "like", v);
export const isNull = (c: AnyRef) => new Cond(`${c.sql} is null`);
export const inArray = <T>(c: ColRef<any, any, T, any>, v: readonly T[]) => new Cond(`${c.sql} = any($?)`, [v]);
export const and = (...cs: Cond[]) => new Cond(cs.map((c) => `(${c.text})`).join(" and "), cs.flatMap((c) => c.params));
export const or = (...cs: Cond[]) => new Cond(cs.map((c) => `(${c.text})`).join(" or "), cs.flatMap((c) => c.params));

const numberParams = (text: string) => { let i = 0; return text.replace(/\$\?/g, () => `$${++i}`); };

type Fields = Record<string, AnyRef>;
type IsUnion<T, U = T> = T extends any ? ([U] extends [T] ? false : true) : never;

type Picked<F extends Fields, Nul extends string> = Prettify<{
  [K in keyof F]: F[K] extends ColRef<infer TN, any, infer T, infer NN> ? (TN extends Nul ? T | null : NN extends true ? T : T | null) : never;
}>;
type AllRows<S extends Record<string, AnyTable>, Nul extends string> = IsUnion<keyof S> extends false
  ? Select<S[keyof S]>
  : { [K in keyof S]: K extends Nul ? Select<S[K]> | null : Select<S[K]> };
type Result<F extends Fields | undefined, S extends Record<string, AnyTable>, Nul extends string> =
  F extends Fields ? Picked<F, Nul> : AllRows<S, Nul>;

export class SelectQuery<F extends Fields | undefined, S extends Record<string, AnyTable>, Nul extends string> {
  declare readonly $result: Result<F, S, Nul>;
  constructor(private fields: F, private root: AnyTable, private joins: string[] = [], private conds: Cond[] = [], private tail = "") {}
  private join<T extends AnyTable>(kind: string, t: T, on: Cond) { return new SelectQuery<F, any, any>(this.fields, this.root, [...this.joins, `${kind} join "${t.$name}" on ${on.text}`], this.conds, this.tail); }
  innerJoin<T extends AnyTable>(t: T, on: Cond): SelectQuery<F, Prettify<S & { [N in T["$name"]]: T }>, Nul> { return this.join("inner", t, on); }
  leftJoin<T extends AnyTable>(t: T, on: Cond): SelectQuery<F, Prettify<S & { [N in T["$name"]]: T }>, Nul | T["$name"]> { return this.join("left", t, on); }
  where(c: Cond): this { return new SelectQuery(this.fields, this.root, this.joins, [...this.conds, c], this.tail) as this; }
  limit(n: number): this { return new SelectQuery(this.fields, this.root, this.joins, this.conds, ` limit ${n}`) as this; }
  toSQL(): { text: string; params: unknown[] } {
    const cols = this.fields ? Object.entries(this.fields).map(([a, r]) => `${r.sql} as "${a}"`).join(", ") : `"${this.root.$name}".*`;
    const w = this.conds.length ? ` where ${this.conds.map((c) => c.text).join(" and ")}` : "";
    const text = `select ${cols} from "${this.root.$name}"${this.joins.map((j) => " " + j).join("")}${w}${this.tail}`;
    return { text: numberParams(text), params: this.conds.flatMap((c) => c.params) };
  }
}
export class SelectStart<F extends Fields | undefined> {
  constructor(private fields: F) {}
  from<T extends AnyTable>(t: T): SelectQuery<F, { [N in T["$name"]]: T }, never> { return new SelectQuery(this.fields, t) as any; }
}

export class InsertQuery<T extends AnyTable> {
  declare readonly $result: Select<T>;
  constructor(private t: T, private row?: Record<string, unknown>) {}
  values(v: Insert<T>): InsertQuery<T> { return new InsertQuery(this.t, v as any); }
  toSQL() {
    const cols = Object.keys(this.row ?? {});
    const names = cols.map((k) => (this.t as any)[k].sql.split(".")[1]);
    return { text: `insert into "${this.t.$name}" (${names.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning *`, params: cols.map((k) => this.row![k]) };
  }
}
export class UpdateQuery<T extends AnyTable> {
  constructor(private t: T, private row: Record<string, unknown> = {}, private cond?: Cond) {}
  set(v: Update<T>): UpdateQuery<T> { return new UpdateQuery(this.t, v as any, this.cond); }
  where(c: Cond): UpdateQuery<T> { return new UpdateQuery(this.t, this.row, c); }
  toSQL() {
    const cols = Object.keys(this.row);
    const sets = cols.map((k, i) => `${(this.t as any)[k].sql.split(".")[1]} = $${i + 1}`).join(", ");
    return { text: `update "${this.t.$name}" set ${sets}${this.cond ? " where " + numberParams(this.cond.text.replace(/\$\?/g, () => "$?")) : ""}`, params: cols.map((k) => this.row[k]) };
  }
}
