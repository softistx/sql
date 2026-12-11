// Generates fixture/schema.ts: 50 generic restaurant/retail tables, acyclic FKs, relations derived from FKs.
type Spec = [name: string, ...cols: string[]];
const specs: Spec[] = [
  ["organizations", "name:text!", "legalName:text", "currency:enum(EUR|USD|CAD|XAF)!=", "settings:json(settingsSchema)"],
  ["locations", "organizationId>organizations!", "name:text!", "address:text", "timezone:text!=", "active:bool!="],
  ["users", "organizationId>organizations!", "email:text!", "displayName:text!", "role:enum(owner|manager|staff|viewer)!=", "active:bool!=", "lastLoginAt:ts"],
  ["customers", "organizationId>organizations!", "name:text!", "email:text", "phone:text", "birthday:ts", "loyaltyPoints:int!=", "notes:text"],
  ["customer_addresses", "customerId>customers!", "line1:text!", "line2:text", "city:text!", "postalCode:text", "country:text!="],
  ["suppliers", "organizationId>organizations!", "name:text!", "email:text", "phone:text", "rating:int"],
  ["categories", "organizationId>organizations!", "name:text!", "sortOrder:int!="],
  ["brands", "organizationId>organizations!", "name:text!"],
  ["products", "organizationId>organizations!", "categoryId>categories", "brandId>brands", "sku:text!", "name:text!", "description:text", "price:num!", "cost:num", "taxRate:num!=", "active:bool!=", "attributes:json(attrsSchema)"],
  ["product_variants", "productId>products!", "sku:text!", "label:text!", "priceDelta:num!=", "barcode:text"],
  ["warehouses", "locationId>locations!", "name:text!", "capacity:int"],
  ["stock_levels", "variantId>product_variants!", "warehouseId>warehouses!", "quantity:int!=", "reserved:int!=", "reorderPoint:int"],
  ["stock_movements", "variantId>product_variants!", "warehouseId>warehouses!", "delta:int!", "reason:enum(sale|purchase|adjustment|transfer|return)!", "createdById>users"],
  ["purchase_orders", "supplierId>suppliers!", "warehouseId>warehouses!", "status:enum(draft|sent|received|cancelled)!=", "expectedAt:ts", "total:num!="],
  ["purchase_order_lines", "purchaseOrderId>purchase_orders!", "variantId>product_variants!", "quantity:int!", "unitCost:num!"],
  ["price_lists", "organizationId>organizations!", "name:text!", "currency:enum(EUR|USD|CAD|XAF)!="],
  ["price_list_items", "priceListId>price_lists!", "variantId>product_variants!", "price:num!"],
  ["promotions", "organizationId>organizations!", "code:text!", "kind:enum(percent|fixed|bogo)!", "value:num!", "startsAt:ts", "endsAt:ts", "active:bool!="],
  ["promotion_products", "promotionId>promotions!", "productId>products!"],
  ["dining_tables", "locationId>locations!", "label:text!", "seats:int!=", "zone:text"],
  ["reservations", "locationId>locations!", "tableId>dining_tables", "customerId>customers", "partySize:int!", "status:enum(pending|confirmed|seated|cancelled|noshow)!=", "reservedFor:ts!", "notes:text"],
  ["shifts", "locationId>locations!", "userId>users!", "startsAt:ts!", "endsAt:ts!", "role:text"],
  ["orders", "organizationId>organizations!", "locationId>locations!", "customerId>customers", "tableId>dining_tables", "userId>users", "number:text!", "status:enum(open|paid|void|refunded)!=", "channel:enum(dine_in|takeaway|delivery|online)!=", "subtotal:num!=", "tax:num!=", "total:num!=", "placedAt:ts!=", "closedAt:ts", "meta:json(orderMetaSchema)"],
  ["order_lines", "orderId>orders!", "variantId>product_variants!", "quantity:int!=", "unitPrice:num!", "discount:num!=", "note:text"],
  ["order_line_modifiers", "orderLineId>order_lines!", "label:text!", "priceDelta:num!="],
  ["payment_methods", "organizationId>organizations!", "kind:enum(cash|card|transfer|voucher|mobile)!", "label:text!", "active:bool!="],
  ["payments", "orderId>orders!", "methodId>payment_methods!", "amount:num!", "status:enum(pending|captured|failed|refunded)!=", "reference:text", "paidAt:ts"],
  ["refunds", "paymentId>payments!", "amount:num!", "reason:text", "createdById>users"],
  ["invoices", "organizationId>organizations!", "customerId>customers!", "orderId>orders", "number:text!", "status:enum(draft|issued|paid|void)!=", "issuedAt:ts", "dueAt:ts", "total:num!="],
  ["invoice_lines", "invoiceId>invoices!", "description:text!", "quantity:int!=", "unitPrice:num!", "taxRate:num!="],
  ["credit_notes", "invoiceId>invoices!", "number:text!", "amount:num!", "reason:text"],
  ["deliveries", "orderId>orders!", "driverId>users", "addressId>customer_addresses", "status:enum(pending|dispatched|delivered|failed)!=", "dispatchedAt:ts", "deliveredAt:ts"],
  ["delivery_zones", "locationId>locations!", "name:text!", "fee:num!=", "minOrder:num"],
  ["menus", "locationId>locations!", "name:text!", "active:bool!="],
  ["menu_sections", "menuId>menus!", "name:text!", "sortOrder:int!="],
  ["menu_items", "sectionId>menu_sections!", "productId>products!", "sortOrder:int!=", "available:bool!="],
  ["recipes", "productId>products!", "name:text!", "servings:int!="],
  ["ingredients", "organizationId>organizations!", "supplierId>suppliers", "name:text!", "unit:enum(g|kg|ml|l|piece)!"],
  ["recipe_ingredients", "recipeId>recipes!", "ingredientId>ingredients!", "quantity:num!"],
  ["ingredient_stock", "ingredientId>ingredients!", "warehouseId>warehouses!", "quantity:num!="],
  ["loyalty_cards", "customerId>customers!", "number:text!", "points:int!=", "tier:enum(bronze|silver|gold)!="],
  ["loyalty_transactions", "cardId>loyalty_cards!", "orderId>orders", "delta:int!", "reason:text"],
  ["gift_cards", "organizationId>organizations!", "customerId>customers", "code:text!", "balance:num!=", "expiresAt:ts"],
  ["tax_rates", "organizationId>organizations!", "name:text!", "rate:num!", "active:bool!="],
  ["expenses", "organizationId>organizations!", "locationId>locations", "supplierId>suppliers", "category:enum(rent|utilities|supplies|payroll|other)!", "amount:num!", "incurredAt:ts!", "note:text"],
  ["cash_drawers", "locationId>locations!", "openedById>users!", "openedAt:ts!", "closedAt:ts", "openingFloat:num!=", "closingAmount:num"],
  ["cash_movements", "drawerId>cash_drawers!", "kind:enum(in|out)!", "amount:num!", "reason:text"],
  ["audit_logs", "organizationId>organizations!", "userId>users", "action:text!", "entity:text!", "entityId:uuid", "payload:json(auditSchema)"],
  ["notifications", "userId>users!", "title:text!", "body:text", "readAt:ts", "kind:enum(info|warning|alert)!="],
  ["feedback", "orderId>orders", "customerId>customers", "rating:int!", "comment:text", "tags:json(tagsSchema)"],
];

const camel = (s: string) => s.replace(/_(\w)/g, (_, c) => c.toUpperCase());
const dflt = (type: string, key: string, en?: string) =>
  type === "text" ? `""` : type === "int" ? (key === "quantity" ? "1" : "0") : type === "num" ? `"0"` : type === "bool" ? "true" : type === "ts" ? "now()" : `"${en!.split("|")[0]}"`;
const builder: Record<string, string> = { text: "text()", int: "integer()", num: "numeric()", bool: "boolean()", ts: "timestamptz()", uuid: "uuid()" };

let out = `// GENERATED by scripts/gen-fixture.ts. 50 generic restaurant/retail tables.
import { z } from "zod";
import { table, uuid, text, integer, numeric, boolean, timestamptz, enumCol, jsonb, uuidv7, now } from "../src/column.ts";
import { defineRelations, one, many } from "../src/relations.ts";
import { createDb } from "../src/db.ts";

export const settingsSchema = z.object({ locale: z.string(), taxIncluded: z.boolean(), receipt: z.object({ footer: z.string().optional() }) });
export const attrsSchema = z.object({ allergens: z.array(z.string()), tags: z.array(z.string()).optional() });
export const orderMetaSchema = z.object({ source: z.string(), coupons: z.array(z.string()) });
export const auditSchema = z.record(z.string(), z.unknown());
export const tagsSchema = z.array(z.string());

`;
type Fk = { key: string; target: string; nn: boolean };
const fks = new Map<string, Fk[]>();
for (const [name, ...cols] of specs) {
  const v = camel(name);
  out += `export const ${v} = table("${name}", {\n  id: uuid().primaryKey().default(uuidv7()),\n`;
  for (const c of cols) {
    const nn = c.includes("!");
    const hasDef = c.endsWith("=");
    const clean = c.replace(/=$/, "").replace(/!/g, "");
    let expr: string;
    if (clean.includes(">")) {
      const [key, target] = clean.split(">");
      expr = `uuid().references(() => ${camel(target!)}.id)`;
      (fks.get(name) ?? fks.set(name, []).get(name)!).push({ key: key!, target: target!, nn });
      out += `  ${key}: ${expr}${nn ? ".notNull()" : ""},\n`;
      continue;
    }
    const [key, ty] = clean.split(":") as [string, string];
    let type = ty, en: string | undefined;
    const m = /^enum\((.*)\)$/.exec(ty); const j = /^json\((.*)\)$/.exec(ty);
    if (m) { en = m[1]; expr = `enumCol([${en!.split("|").map((x) => `"${x}"`).join(", ")}] as const)`; type = "enum"; }
    else if (j) expr = `jsonb(${j[1]})`;
    else expr = builder[ty]!;
    out += `  ${key}: ${expr}${nn ? ".notNull()" : ""}${hasDef ? `.default(${dflt(type, key, en)})` : ""},\n`;
  }
  out += `  createdAt: timestamptz().notNull().default(now()),\n  updatedAt: timestamptz(),\n});\n\n`;
}
const rel = new Map<string, string[]>();
const add = (t: string, line: string) => (rel.get(t) ?? rel.set(t, []).get(t)!).push(line);
for (const [child, list] of fks) for (const f of list) {
  const rn = f.key.replace(/Id$/, "");
  add(child, `${rn}: one(${camel(f.target)}, { from: ${camel(child)}.${f.key}, to: ${camel(f.target)}.id })`);
  const dup = list.filter((x) => x.target === f.target).length > 1;
  add(f.target, `${camel(child)}${dup ? "By" + f.key[0]!.toUpperCase() + f.key.slice(1) : ""}: many(${camel(child)}, { from: ${camel(f.target)}.id, to: ${camel(child)}.${f.key} })`);
}
out += `export const relations = defineRelations({\n`;
for (const [t, lines] of rel) out += `  ${t}: {\n${lines.map((l) => `    ${l},`).join("\n")}\n  },\n`;
out += `});\n\nexport const db = createDb(relations);\n`;
await Bun.write(new URL("../fixture/schema.ts", import.meta.url), out);
console.log(specs.length, "tables", [...rel.values()].reduce((a, b) => a + b.length, 0), "relations");
