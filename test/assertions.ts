import { z } from "zod";
import { db, orders, orderLines, customers, products, productVariants, orderLineModifiers, payments, paymentMethods, invoices, relations, users } from "../fixture/schema.ts";
import { eq, and, gt, isNull, sql, selectSchema, insertSchema, type Select, type Insert, type Update } from "../src/index.ts";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type IsAny<T> = 0 extends 1 & T ? true : false;
type Expect<T extends true> = T;
type HasAny<T, D extends 1[] = []> = IsAny<T> extends true ? true : D["length"] extends 6 ? false : T extends readonly (infer U)[] ? HasAny<U, [...D, 1]> : T extends Date ? false : T extends object ? true extends { [K in keyof T]: HasAny<T[K], [...D, 1]> }[keyof T] ? true : false : false;
type NoAny<T> = [HasAny<T>] extends [false] ? true : false;

// ---- per-table types
type OrderRow = Select<typeof orders>;
export type _1 = Expect<Equal<OrderRow["status"], "open" | "paid" | "void" | "refunded">>;
export type _2 = Expect<Equal<OrderRow["customerId"], string | null>>;
export type _3 = Expect<Equal<OrderRow["total"], string>>;
export type _4 = Expect<Equal<OrderRow["placedAt"], Date>>;
export type _5 = Expect<Equal<OrderRow["meta"], { source: string; coupons: string[] } | null>>;
export type _6 = Expect<NoAny<OrderRow>>;

type OrderIns = Insert<typeof orders>;
export type _7 = Expect<Equal<keyof { [K in keyof OrderIns as {} extends Pick<OrderIns, K> ? never : K]: 1 }, "organizationId" | "locationId" | "number">>;
export type _8 = Expect<Equal<OrderIns["status"], "open" | "paid" | "void" | "refunded" | undefined>>;
export type _9 = Expect<Equal<OrderIns["id"], string | undefined>>;
export type _10 = Expect<NoAny<OrderIns>>;
export type _11 = Expect<Equal<Update<typeof orders>["total"], string | undefined>>;
export type _12 = Expect<NoAny<Update<typeof orders>>>;

// ---- zod
const os = selectSchema(orders);
export type _13 = Expect<Equal<z.output<typeof os>["status"], OrderRow["status"]>>;
export type _14 = Expect<Equal<z.output<typeof os>["customerId"], string | null>>;
const is = insertSchema(orders);
export type _15 = Expect<Equal<z.output<typeof is>, OrderIns>>;

// ---- select + where
const q1 = db.select({ id: orders.id, total: orders.total, who: customers.name }).from(orders).leftJoin(customers, eq(orders.customerId, customers.id)).where(and(gt(orders.total, "10"), isNull(orders.closedAt)));
type Q1 = typeof q1.$result;
export type _16 = Expect<Equal<Q1, { id: string; total: string; who: string | null }>>;
export type _17 = Expect<NoAny<Q1>>;

// 2 joins, select all => nested by table, nullability by join kind
const q2 = db.select().from(orders).innerJoin(users, eq(orders.userId, users.id)).leftJoin(customers, eq(orders.customerId, customers.id));
type Q2 = typeof q2.$result;
export type _18 = Expect<Equal<Q2["orders"], Select<typeof orders>>>;
export type _19 = Expect<Equal<Q2["users"], Select<typeof users>>>;
export type _20 = Expect<Equal<Q2["customers"], Select<typeof customers> | null>>;
export type _21 = Expect<NoAny<Q2>>;
const q3 = db.select().from(orders);
export type _22 = Expect<Equal<typeof q3.$result, Select<typeof orders>>>;

// 2-join picked columns
const q4 = db.select({ n: orders.number, u: users.email, c: customers.name }).from(orders).innerJoin(users, eq(orders.userId, users.id)).leftJoin(customers, eq(orders.customerId, customers.id));
export type _23 = Expect<Equal<typeof q4.$result, { n: string; u: string; c: string | null }>>;

// ---- find: 3 levels
const f = db.find(orders, { with: { customer: true, orderLines: { with: { variant: { with: { product: true } }, orderLineModifiers: true } }, payments: { with: { method: true } } } });
type F = typeof f.$result;
export type _24 = Expect<Equal<F["customer"], (Select<typeof customers> | null)>>;
export type _25 = Expect<Equal<F["orderLines"][number]["variant"]["product"]["name"], string>>;
export type _26 = Expect<Equal<F["orderLines"][number]["variant"]["product"]["categoryId"], string | null>>;
export type _27 = Expect<Equal<F["orderLines"][number]["orderLineModifiers"][number]["label"], string>>;
export type _28 = Expect<Equal<F["payments"][number]["method"]["kind"], "cash" | "card" | "transfer" | "voucher" | "mobile">>;
export type _29 = Expect<NoAny<F>>;
// relation not asked for is absent
export type _30 = Expect<Equal<"invoices" extends keyof F ? true : false, false>>;
// level-2 relation not asked for is absent
export type _31 = Expect<Equal<"variant" extends keyof F["orderLines"][number]["orderLineModifiers"][number] ? true : false, false>>;
const f0 = db.find(orders);
export type _32 = Expect<Equal<typeof f0.$result, Select<typeof orders>>>;

// unknown relation names rejected at every depth
// @ts-expect-error
db.find(orders, { with: { nope: true } });
// @ts-expect-error
db.find(orders, { with: { orderLines: { with: { nope: true } } } });

// ---- raw sql
const raw = sql<{ id: string; n: number }>`select ${orders.id} as id, count(*)::int as n from ${orders} where ${orders.total} > ${"5"} and ${orders.createdAt} > ${new Date()}`;
export type _33 = Expect<Equal<typeof raw.$row, { id: string; n: number }>>;
export const rawText = raw.text;
// @ts-expect-error unsupported param type
sql`select ${Symbol("x")}`;

// ---- insert/update
db.insert(orders).values({ organizationId: "a", locationId: "b", number: "1" });
db.update(orders).set({ status: "paid" }).where(eq(orders.id, "x"));
// @ts-expect-error bad enum member
db.update(orders).set({ status: "shipped" });
// @ts-expect-error not a column of this table
db.select({ x: orders.nope });
void [orderLines, products, productVariants, orderLineModifiers, payments, paymentMethods, invoices, relations];
