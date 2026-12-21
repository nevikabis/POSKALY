import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, table, idRef, money, qty, timestamps } from "../columns";
import { products, productVariants, locations } from "./catalog";
import { customers } from "./parties";
import { users as staff } from "./identity";
import { quotations, sales } from "./sales";

/**
 * CG3 W3-T9 (G6.2, G6.3, G6.6, G6.7, G6.9, G16.3): sales orders, their deliveries, and the warehouse layout.
 *
 * - `sales_orders` / `sales_order_lines`: an order promised to a customer: priced as a quotation is (the lines freeze
 *   the price, tax and discount the server worked out), held against stock (`stock_reservations` with the holder kind
 *   `sales_order`), delivered in parts and invoiced per delivery or at the end. `qty_delivered` moves only when a delivery
 *   is dispatched (the stock leaves then, through the single writer); the units of a delivery still `ready` are not yet
 *   delivered, only set aside from "left".
 * - `deliveries` / `delivery_lines`: one trip of goods against one order: `ready` -> `on_the_way` -> `delivered`, or
 *   `cancelled` while still `ready` (nothing has left yet). Proof (who received, the signature, photos) sits on the
 *   delivery. `invoice_sale_id` is the credit sale that invoiced it; one sale may invoice several deliveries ("at the end").
 * - `warehouse_zones` / `bin_locations`: the layout inside a warehouse (a `locations` row of kind `warehouse` whose
 *   `parent_location_id` is its branch): zones ("A"), bins ("A-01-03"). Which item sits in which bin is the stock
 *   level's existing `bin` text, so a bin's units are the levels that name its code.
 * - `warehouse_serves`: the other branches a shared warehouse sends stock to.
 *
 * Columns this task needs on tables of other files are in `docs/client-gap-3/joins/W3-T9.md`: `quotations.kind`,
 * `quotations.customer_po`, `sales.customer_po`, `customers.account_rep_id`, `locations.parent_location_id`,
 * `purchase_order_lines.receive_location_id`, `commission_rules.base`.
 */

export const SALES_ORDER_STATUSES = ["draft", "confirmed", "partly_delivered", "delivered", "closed", "cancelled"] as const;
export type SalesOrderStatus = (typeof SALES_ORDER_STATUSES)[number];

export const SALES_DELIVERY_STATUSES = ["ready", "on_the_way", "delivered", "cancelled"] as const;
export type SalesDeliveryStatus = (typeof SALES_DELIVERY_STATUSES)[number];

export const DELIVERY_METHODS = ["pickup", "own", "courier"] as const;
export type DeliveryMethod = (typeof DELIVERY_METHODS)[number];

export const SALES_ORDER_INVOICE_MODES = ["per_delivery", "at_end"] as const;
export type SalesOrderInvoiceMode = (typeof SALES_ORDER_INVOICE_MODES)[number];

export const BIN_TYPES = ["shelf", "pallet", "floor"] as const;
export type BinType = (typeof BIN_TYPES)[number];

/** The reservation holder kind a sales order's holds carry (`stock_reservations.holder_kind`; join line). */
export const SALES_ORDER_HOLDER_KIND = "sales_order" as const;

export const MAX_SALES_ORDER_LINES = 300;
export const CUSTOMER_PO_MAX = 40;
export const MAX_BINS_PER_RUN = 2000;

export interface SalesOrderEventJson {
  type: string;
  at: string;
  actor?: { userId: string | null };
  note?: string;
  [key: string]: unknown;
}

export interface DeliveryProofFileJson {
  name: string;
  url: string;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const salesOrders = table(
  "sales_orders",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    status: text().$type<SalesOrderStatus>().notNull().default("draft"),
    /** The branch the order is sold at (reports, numbering). */
    locationId: idRef().notNull(),
    /** Where stock is held and delivered from by default (a branch or a warehouse); null: the order's branch. */
    shipFromLocationId: idRef(),
    customerId: idRef().notNull(),
    /** A company account's contact (`customer_contacts`, W3-T10); no foreign key here. */
    contactId: idRef(),
    /** The buyer's own purchase order number (G6.3). */
    customerPo: varchar({ length: CUSTOMER_PO_MAX }),
    deliveryAddress: text(),
    /** The day the customer was promised the goods. */
    promisedOn: date({ mode: "string" }),
    invoiceMode: text().$type<SalesOrderInvoiceMode>().notNull().default("per_delivery"),
    /** Hold stock for the order once confirmed. */
    reserveStock: boolean().notNull().default(true),
    quotationId: idRef(),
    /** The customer's account rep when the order was taken (G6.9). */
    accountRepId: idRef(),
    currency: varchar({ length: 3 }).notNull(),
    pricesIncludeTax: boolean().notNull().default(false),
    subtotal: money().notNull().default(0),
    discountTotal: money().notNull().default(0),
    taxTotal: money().notNull().default(0),
    total: money().notNull().default(0),
    taxExemption: jsonb().$type<Record<string, unknown>>(),
    /** To the customer (printed). */
    note: text(),
    internalNote: text(),
    events: jsonb().$type<SalesOrderEventJson[]>().notNull().default(sql`'[]'::jsonb`),
    /** Pinned by every header write (412 on a stale edit). */
    version: integer().notNull().default(1),
    requestKey: varchar({ length: 100 }),
    createdBy: idRef(),
    confirmedAt: at(),
    closedAt: at(),
    cancelledAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("sales_orders_number_key").on(t.number),
    uniqueIndex("sales_orders_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    uniqueIndex("sales_orders_quotation_key").on(t.quotationId).where(sql`${t.quotationId} is not null and ${t.status} <> 'cancelled'`),
    index("sales_orders_status_promised_idx").on(t.status, t.promisedOn),
    index("sales_orders_customer_idx").on(t.customerId, t.createdAt.desc().nullsFirst()),
    index("sales_orders_location_idx").on(t.locationId, t.status),
    check("sales_orders_status_check", oneOf(t.status, SALES_ORDER_STATUSES)),
    check("sales_orders_invoice_mode_check", oneOf(t.invoiceMode, SALES_ORDER_INVOICE_MODES)),
    check("sales_orders_currency_check", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("sales_orders_totals_check", sql`${t.subtotal} >= 0 and ${t.discountTotal} >= 0 and ${t.taxTotal} >= 0 and ${t.total} >= 0`),
    check("sales_orders_events_check", sql`jsonb_typeof(${t.events}) = 'array'`),
    check("sales_orders_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "sales_orders_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "sales_orders_ship_from_fkey", columns: [t.shipFromLocationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "sales_orders_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "sales_orders_quotation_id_fkey", columns: [t.quotationId], foreignColumns: [quotations._id] }),
    foreignKey({ name: "sales_orders_account_rep_id_fkey", columns: [t.accountRepId], foreignColumns: [staff.id] }),
    foreignKey({ name: "sales_orders_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

export const salesOrderLines = table(
  "sales_order_lines",
  {
    _id: idPk(),
    orderId: idRef().notNull(),
    position: integer().notNull(),
    productId: idRef().notNull(),
    variantId: idRef(),
    /** The product as it was named and coded when ordered. */
    name: text().notNull(),
    sku: text(),
    /** Units ordered. */
    qty: qty().notNull(),
    /** Units that have left (a dispatched delivery); never more than `qty`. */
    qtyDelivered: qty().notNull().default(0),
    /** Units on an invoice (a sale made from deliveries). */
    qtyInvoiced: qty().notNull().default(0),
    /** One unit's price as the order froze it. */
    unitPrice: money().notNull(),
    priceSource: text().notNull().default("catalogue"),
    lineDiscount: jsonb().$type<Record<string, unknown>>(),
    taxGroup: jsonb().$type<Record<string, unknown>>(),
    taxAmount: money().notNull().default(0),
    /** The line's amount before tax, as quoted. */
    amount: money().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("sales_order_lines_position_key").on(t.orderId, t.position),
    index("sales_order_lines_product_idx").on(t.productId),
    check("sales_order_lines_qty_check", sql`${t.qty} > 0`),
    check("sales_order_lines_delivered_check", sql`${t.qtyDelivered} >= 0 and ${t.qtyDelivered} <= ${t.qty}`),
    check("sales_order_lines_invoiced_check", sql`${t.qtyInvoiced} >= 0 and ${t.qtyInvoiced} <= ${t.qtyDelivered}`),
    check("sales_order_lines_price_check", sql`${t.unitPrice} >= 0`),
    foreignKey({ name: "sales_order_lines_order_id_fkey", columns: [t.orderId], foreignColumns: [salesOrders._id] }),
    foreignKey({ name: "sales_order_lines_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "sales_order_lines_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
  ],
);

export const deliveries = table(
  "deliveries",
  {
    _id: idPk(),
    /** `DN-0031`. */
    number: varchar({ length: 40 }).notNull(),
    orderId: idRef().notNull(),
    status: text().$type<SalesDeliveryStatus>().notNull().default("ready"),
    /** Where the goods leave from (a branch or a warehouse). */
    fromLocationId: idRef().notNull(),
    method: text().$type<DeliveryMethod>().notNull().default("pickup"),
    deliveryOn: date({ mode: "string" }),
    /** Our delivery: the staff member driving. */
    driverId: idRef(),
    note: text(),
    /** "Back-order the rest" off: once this delivery has left, the order is closed and the rest is not delivered. */
    closesOrder: boolean().notNull().default(false),
    /** The stock movements' call key, so a retry finds what already left. */
    stockKey: varchar({ length: 100 }),
    receivedBy: varchar({ length: 200 }),
    /** The signature as a PNG data URL (kept small by the service). */
    signature: text(),
    proofFiles: jsonb().$type<DeliveryProofFileJson[]>().notNull().default(sql`'[]'::jsonb`),
    proofNote: text(),
    /** The credit sale that invoiced this delivery. */
    invoiceSaleId: idRef(),
    events: jsonb().$type<SalesOrderEventJson[]>().notNull().default(sql`'[]'::jsonb`),
    requestKey: varchar({ length: 100 }),
    createdBy: idRef(),
    dispatchedAt: at(),
    deliveredAt: at(),
    cancelledAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("deliveries_number_key").on(t.number),
    uniqueIndex("deliveries_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("deliveries_order_idx").on(t.orderId, t.createdAt),
    index("deliveries_status_idx").on(t.status, t.deliveryOn),
    check("deliveries_status_check", oneOf(t.status, SALES_DELIVERY_STATUSES)),
    check("deliveries_method_check", oneOf(t.method, DELIVERY_METHODS)),
    check("deliveries_proof_files_check", sql`jsonb_typeof(${t.proofFiles}) = 'array'`),
    check("deliveries_events_check", sql`jsonb_typeof(${t.events}) = 'array'`),
    foreignKey({ name: "deliveries_order_id_fkey", columns: [t.orderId], foreignColumns: [salesOrders._id] }),
    foreignKey({ name: "deliveries_from_location_id_fkey", columns: [t.fromLocationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "deliveries_driver_id_fkey", columns: [t.driverId], foreignColumns: [staff.id] }),
    foreignKey({ name: "deliveries_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "deliveries_invoice_sale_id_fkey", columns: [t.invoiceSaleId], foreignColumns: [sales._id] }),
  ],
);

export const deliveryLines = table(
  "delivery_lines",
  {
    _id: idPk(),
    deliveryId: idRef().notNull(),
    orderLineId: idRef().notNull(),
    productId: idRef().notNull(),
    variantId: idRef(),
    qty: qty().notNull(),
    /** The bin the units are picked from (the stock level's own bin when the delivery was made). */
    bin: varchar({ length: 40 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("delivery_lines_order_line_key").on(t.deliveryId, t.orderLineId),
    index("delivery_lines_order_line_idx").on(t.orderLineId),
    check("delivery_lines_qty_check", sql`${t.qty} > 0`),
    foreignKey({ name: "delivery_lines_delivery_id_fkey", columns: [t.deliveryId], foreignColumns: [deliveries._id] }),
    foreignKey({ name: "delivery_lines_order_line_id_fkey", columns: [t.orderLineId], foreignColumns: [salesOrderLines._id] }),
    foreignKey({ name: "delivery_lines_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "delivery_lines_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
  ],
);

// BT port wave 2: posmic's warehouse layout (warehouse_zones, bin_locations, warehouse_serves) is not ported.
