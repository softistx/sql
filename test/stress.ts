import { db, orders, orderLines, productVariants, products, categories, customers, users, payments, paymentMethods, locations } from "../fixture/schema.ts";
import { eq } from "../src/index.ts";
// 7-table join
const j = db.select().from(orders)
  .leftJoin(customers, eq(orders.customerId, customers.id))
  .leftJoin(users, eq(orders.userId, users.id))
  .innerJoin(locations, eq(orders.locationId, locations.id))
  .innerJoin(orderLines, eq(orderLines.orderId, orders.id))
  .innerJoin(productVariants, eq(orderLines.variantId, productVariants.id))
  .leftJoin(products, eq(productVariants.productId, products.id))
  .leftJoin(categories, eq(products.categoryId, categories.id));
export const r: typeof j.$result["categories"] = null;
export const r2: string = (null as unknown as typeof j.$result)["order_lines"].note ?? "";
// 5-level find
const f = db.find(orders, { with: { orderLines: { with: { variant: { with: { product: { with: { category: { with: { organization: true } } } } } } } }, payments: { with: { method: { with: { organization: true } } } } } });
export const n: string = (null as unknown as typeof f.$result).orderLines[0]!.variant.product.category!.organization.name;
void [paymentMethods, payments];
