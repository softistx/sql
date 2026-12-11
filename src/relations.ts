import { ColRef, type AnyTable, type Prettify, type Select } from "./column.ts";

type AnyRef = ColRef<any, any, any, any>;
export class One<T extends AnyTable = AnyTable, Nullable extends boolean = boolean> { declare readonly $nullable: Nullable; constructor(readonly target: T, readonly from: AnyRef, readonly to: AnyRef) {} }
export class Many<T extends AnyTable = AnyTable> { declare readonly $many: true; constructor(readonly target: T, readonly from: AnyRef, readonly to: AnyRef) {} }
type AnyRel = One<AnyTable, boolean> | Many<AnyTable>;

/** many-to-one: `from` is the foreign key on this table. Nullable when the FK column is. */
export const one = <T extends AnyTable, NN extends boolean>(target: T, o: { from: ColRef<any, any, any, NN>; to: AnyRef }): One<T, NN extends true ? false : true> => new One(target, o.from, o.to) as any;
/** one-to-many: `to` is the foreign key on the child table. */
export const many = <T extends AnyTable>(target: T, o: { from: AnyRef; to: AnyRef }): Many<T> => new Many(target, o.from, o.to);

export type Relations = Record<string, Record<string, AnyRel>>;
export const defineRelations = <R extends Relations>(r: R): R => r;

type RelsOf<R extends Relations, T extends AnyTable> = T["$name"] extends keyof R ? R[T["$name"]] : {};
type TargetOf<X> = X extends One<infer T, any> ? T : X extends Many<infer T> ? T : never;

/** The `with` argument: only declared relations, recursively. */
export type WithArg<R extends Relations, T extends AnyTable> = {
  [K in keyof RelsOf<R, T>]?: true | { with?: WithArg<R, TargetOf<RelsOf<R, T>[K]>> };
};
/** Rejects unknown relation names at any depth (excess-property check for inferred generics). */
export type CheckWith<R extends Relations, T extends AnyTable, W> = {
  [K in keyof W]: K extends keyof RelsOf<R, T>
    ? W[K] extends { with: infer W2 } ? { with: CheckWith<R, TargetOf<RelsOf<R, T>[K]>, W2> } : unknown
    : never;
};

type SubWith<W> = W extends { with: infer X } ? X : {};
export type FindRow<R extends Relations, T extends AnyTable, W> = Prettify<
  Select<T> & {
    [K in keyof W & keyof RelsOf<R, T>]: RelsOf<R, T>[K] extends infer X
      ? X extends One<infer U, infer N> ? (N extends true ? FindRow<R, U, SubWith<W[K]>> | null : FindRow<R, U, SubWith<W[K]>>)
      : X extends Many<infer U> ? FindRow<R, U, SubWith<W[K]>>[] : never
      : never;
  }
>;

export class FindQuery<Row> {
  declare readonly $result: Row;
  constructor(readonly text: string) {}
  toSQL() { return { text: this.text, params: [] as unknown[] }; }
}
