import { db, orders, orderLines } from "../fixture/schema.ts";

// 1. wrong column name
db.select({ id: orders.id, total: orders.totl }).from(orders);

// 2. wrong value type (quantity is a number)
db.insert(orderLines).values({ orderId: "o", variantId: "v", unitPrice: "3.50", quantity: "2" });

// 3. missing required insert field (number is notNull without default)
db.insert(orders).values({ organizationId: "org", locationId: "loc" });
