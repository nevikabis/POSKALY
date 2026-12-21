import * as z from "zod";
import { component } from "./components";
import { CREATED_OR_REPLAYED, defineRoute } from "./route";
import { decimalIn, IdSchema, InstantSchema, listPage, listQuery, Money, Quantity } from "./common";

/**
 * CG3 W3-T9 (G6.2, G6.3, G6.6, G6.7, G6.9, G16.3): sales orders, deliveries, back-orders, warehouses with their zones and
 * bins, the places a document can be delivered to, and the account-rep commission line.
 * Services: packages/core/src/sales-orders/*.
 *
 * - Sales orders: read with `sales_orders.view`, written with `sales_orders.manage` (confirming over the customer's
 *   credit limit also needs `customers.manage_credit`). Plan feature `sales_orders` (the join maps `salesOrders.`,
 *   `deliveries.` and `salesOrderBackorders.` in `features.ts`).
 * - Deliveries: planned, sent, cancelled and confirmed with `sales_orders.deliver`.
 * - Warehouses: read with `inventory.view`, written with `settings.inventory`; the inventory module's gate
 *   (`module: "inventory"`), not a plan feature of `sales_orders` (coordinator, 25 Nov).
 * - A header write that names the `version` read answers 412 when the order moved since.
 */

const MEMBER = ["member"] as const;
const IdParams = z.object({ id: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");

const ORDER_READ = { auth: MEMBER, permission: "sales_orders.view", rateLimit: { action: "sales-orders:read", preset: "browse" }, tags: ["sales-orders"] } as const;
const ORDER_WRITE = { auth: MEMBER, permission: "sales_orders.manage", rateLimit: { action: "sales-orders:write", preset: "moderate" }, tags: ["sales-orders"] } as const;
const DELIVER = { auth: MEMBER, permission: "sales_orders.deliver", rateLimit: { action: "sales-orders:deliver", preset: "moderate" }, tags: ["sales-orders"] } as const;
const WH_READ = { module: "inventory", auth: MEMBER, permission: "inventory.view", rateLimit: { action: "warehouses:read", preset: "browse" }, tags: ["warehouses"] } as const;
const WH_WRITE = { module: "inventory", auth: MEMBER, permission: "settings.inventory", rateLimit: { action: "warehouses:write", preset: "moderate" }, tags: ["warehouses"] } as const;

const OrderStatus = z.enum(["draft", "confirmed", "partly_delivered", "delivered", "closed", "cancelled"]);
const DeliveryStatus = z.enum(["ready", "on_the_way", "delivered", "cancelled"]);
const Method = z.enum(["pickup", "own", "courier"]);
const InvoiceMode = z.enum(["per_delivery", "at_end"]);
const Version = z.number().int().min(1).nullable().optional().describe("The `version` read: a write since answers 412.");

const LineDiscount = z.object({ type: z.enum(["percent", "amount"]), value: decimalIn("money", { min: 0 }) });

const LineInput = z.object({
  productId: IdSchema,
  variantId: IdSchema.nullable().optional(),
  packUnitId: IdSchema.nullable()
    .optional()
    .describe("BT Wholesale QA (posmic D-804): ordered in this pack of the item (one it is sold in): `qty` counts packs and a typed `price` is one pack's. The line is kept in the base unit."),
  qty: decimalIn("quantity", { gt: 0 }),
  price: decimalIn("money", { min: 0 }).nullable().optional().describe("A changed price: needs the right to override prices; null: the price lists' and shelf price."),
  lineDiscount: LineDiscount.nullable().optional(),
});

const OrderBody = z.object({
  locationId: IdSchema.describe("The branch the order is sold at."),
  shipFromLocationId: IdSchema.nullable().optional().describe("A branch or warehouse stock is held and delivered from; default the branch."),
  customerId: IdSchema,
  contactId: IdSchema.nullable().optional().describe("A company account's contact."),
  customerPo: z.string().trim().max(40).nullable().optional().describe("The buyer's own purchase order number."),
  deliveryAddress: z.string().trim().max(1000).nullable().optional(),
  promisedOn: Day.nullable().optional(),
  invoiceMode: InvoiceMode.default("per_delivery"),
  reserveStock: z.boolean().default(true),
  accountRepId: IdSchema.nullable().optional().describe("Default: the customer's account rep."),
  note: z.string().trim().max(2000).nullable().optional(),
  internalNote: z.string().trim().max(2000).nullable().optional(),
  lines: z.array(LineInput).min(1).max(300),
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/).nullable().optional(),
  version: Version,
});

export const SalesOrderLineSchema = component(
  "SalesOrderLine",
  z.object({
    id: IdSchema,
    position: z.number().int(),
    productId: IdSchema,
    variantId: IdSchema.nullable(),
    name: z.string(),
    sku: z.string().nullable(),
    ordered: Quantity,
    reserved: Quantity.describe("Units held for this line by the order's reservation."),
    delivered: Quantity,
    invoiced: Quantity,
    backordered: Quantity.describe("Units still to deliver that the order does not hold: waiting for stock."),
    unitPrice: Money,
    lineTotal: Money.describe("The line with its tax."),
    lineDiscount: z.looseObject({}).nullable(),
  }),
  "One line of a sales order (CG3 W3-T9).",
);

const DeliverySummarySchema = z.object({
  id: IdSchema,
  number: z.string(),
  orderId: IdSchema,
  orderNumber: z.string(),
  customerName: z.string(),
  status: DeliveryStatus,
  method: Method,
  fromLocationId: IdSchema,
  fromName: z.string(),
  deliveryOn: Day.nullable(),
  driverName: z.string().nullable(),
  units: Quantity,
  signed: z.boolean(),
  createdAt: InstantSchema,
  invoiceSaleId: IdSchema.nullable(),
});

const HistorySchema = z.array(z.looseObject({ type: z.string(), at: z.string() }));

export const SalesOrderSchema = component(
  "SalesOrder",
  z.object({
    id: IdSchema,
    number: z.string(),
    status: OrderStatus,
    locationId: IdSchema,
    locationName: z.string(),
    shipFromLocationId: IdSchema.nullable(),
    shipFromName: z.string().nullable(),
    customerId: IdSchema,
    customerName: z.string(),
    contactId: IdSchema.nullable(),
    customerPo: z.string().nullable(),
    deliveryAddress: z.string().nullable(),
    promisedOn: Day.nullable(),
    daysLate: z.number().int().describe("Days the promise is past while the order is open; 0 otherwise."),
    invoiceMode: InvoiceMode,
    reserveStock: z.boolean(),
    quotationId: IdSchema.nullable(),
    quotationNumber: z.string().nullable(),
    accountRepId: IdSchema.nullable(),
    accountRepName: z.string().nullable(),
    currency: z.string(),
    pricesIncludeTax: z.boolean(),
    subtotal: Money,
    discountTotal: Money,
    taxTotal: Money,
    total: Money,
    note: z.string().nullable(),
    internalNote: z.string().nullable(),
    version: z.number().int(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
    lines: z.array(SalesOrderLineSchema),
    figures: z.object({ ordered: Quantity, delivered: Quantity, invoiced: Quantity, backordered: Quantity, invoicedAmount: Money, balanceDue: Money }),
    deliveries: z.array(DeliverySummarySchema),
    invoices: z.array(z.object({ saleId: IdSchema, number: z.string(), soldAt: InstantSchema, total: Money, due: Money, status: z.string(), paymentStatus: z.string() })),
    history: HistorySchema,
    actions: z.array(z.string()).describe("What the order allows now: confirm, edit, createDelivery, createInvoice, releaseReservations, close, cancel, duplicate."),
    overCreditBy: Money.describe("How far this order takes the customer over their credit limit; 0 when it does not."),
    waiting: z.object({ units: Quantity, expected: z.object({ poNumber: z.string(), expectedOn: Day.nullable() }).nullable() }).nullable(),
  }),
  "A sales order with its lines, deliveries, invoices and history (CG3 W3-T9, G6.2).",
);

const ListRowSchema = z.object({
  id: IdSchema,
  number: z.string(),
  status: OrderStatus,
  customerId: IdSchema,
  customerName: z.string(),
  customerPo: z.string().nullable(),
  createdAt: InstantSchema,
  promisedOn: Day.nullable(),
  daysLate: z.number().int(),
  ordered: Quantity,
  delivered: Quantity,
  backordered: Quantity,
  total: Money,
  currency: z.string(),
  locationName: z.string(),
  accountRepName: z.string().nullable(),
});

const REFUSALS = "Refused: a customer or product that does not exist, a combo (add its items), a price override without the right to, an order that is not in a state for it (409 `SALES_ORDER_STATUS`).";

export const salesOrderListContract = defineRoute({
  id: "salesOrders.list",
  method: "GET",
  path: "/api/v1/sales-orders",
  ...ORDER_READ,
  querystring: listQuery({
    status: z.union([z.enum(["to_deliver", "all"]), OrderStatus]).default("to_deliver").describe("`to_deliver`: confirmed and partly delivered."),
    customerId: IdSchema.optional(),
    locationId: IdSchema.optional(),
    repId: IdSchema.optional(),
    promisedBefore: Day.optional(),
    search: z.string().trim().max(200).optional().describe("Number, customer name or the buyer's PO."),
  }),
  summary: "Sales orders, newest first",
  description: "Each with how much is delivered and back-ordered. `counts` are the tab badges: open orders, open deliveries, products waiting.",
  response: listPage(ListRowSchema, { counts: z.object({ orders: z.number().int(), deliveries: z.number().int(), backorders: z.number().int() }) }),
});

export const salesOrderGetContract = defineRoute({
  id: "salesOrders.get",
  method: "GET",
  path: "/api/v1/sales-orders/:id",
  ...ORDER_READ,
  params: IdParams,
  summary: "A sales order",
  description: "With its lines (reserved, delivered, back-ordered), deliveries, invoices and history.",
  response: SalesOrderSchema,
});

export const salesOrderCreateContract = defineRoute({
  id: "salesOrders.create",
  method: "POST",
  path: "/api/v1/sales-orders",
  ...ORDER_WRITE,
  status: CREATED_OR_REPLAYED,
  body: OrderBody,
  summary: "Take a sales order (a draft)",
  description: `Priced like a quotation; nothing is held or moved until it is confirmed. A repeated \`requestKey\` answers the first order. ${REFUSALS}`,
  response: z.object({ id: IdSchema, number: z.string(), replayed: z.boolean() }),
});

export const salesOrderUpdateContract = defineRoute({
  id: "salesOrders.update",
  method: "PUT",
  path: "/api/v1/sales-orders/:id",
  ...ORDER_WRITE,
  params: IdParams,
  body: OrderBody,
  summary: "Save a draft, or a confirmed order nothing has been delivered on",
  description: `Saved whole and priced again. ${REFUSALS}`,
  response: z.object({ id: IdSchema, number: z.string() }),
});

const VersionBody = z.object({ version: Version });

export const salesOrderConfirmContract = defineRoute({
  id: "salesOrders.confirm",
  method: "POST",
  path: "/api/v1/sales-orders/:id/confirm",
  ...ORDER_WRITE,
  params: IdParams,
  // BT W2 Wholesale (D-764): the credit hold's override, with its reason.
  body: VersionBody.extend({ creditOverride: z.object({ reason: z.string().min(3).max(500) }).nullable().optional() }),
  summary: "Confirm a draft order: check credit, hold stock",
  description: "Holds what the branch can promise; the rest is back-ordered. Over the customer's credit limit needs `customers.manage_credit` (409 `CONFLICT` with `details.overBy` otherwise). BT W2 (D-764): a customer whose credit is held (oldest due past Settings → POS `creditHoldDays`, or blacklisted for credit) needs `customers.credit_hold_override` and `creditOverride.reason` (409 `CONFLICT` with `details.creditHold` otherwise).",
  response: z.object({ id: IdSchema, status: z.literal("confirmed"), held: Quantity }),
});

export const salesOrderCloseContract = defineRoute({
  id: "salesOrders.close",
  method: "POST",
  path: "/api/v1/sales-orders/:id/close",
  ...ORDER_WRITE,
  params: IdParams,
  body: VersionBody,
  summary: "Close an order: what is not delivered will not be",
  description: "Needs no delivery still `ready`. The order's holds go.",
  response: z.object({ id: IdSchema, status: z.enum(["closed", "cancelled"]) }),
});

export const salesOrderCancelContract = defineRoute({
  id: "salesOrders.cancel",
  method: "POST",
  path: "/api/v1/sales-orders/:id/cancel",
  ...ORDER_WRITE,
  params: IdParams,
  body: VersionBody,
  summary: "Cancel an order nothing has been delivered on",
  description: "The holds go. An order with a delivery is closed instead (409 `SALES_ORDER_STATUS`).",
  response: z.object({ id: IdSchema, status: z.enum(["closed", "cancelled"]) }),
});

export const salesOrderReleaseContract = defineRoute({
  id: "salesOrders.release",
  method: "POST",
  path: "/api/v1/sales-orders/:id/release",
  ...ORDER_WRITE,
  params: IdParams,
  summary: "Release the order's reservations",
  description: "Frees the held units and stops holding for this order.",
  response: z.object({ id: IdSchema, released: z.number().int() }),
});

export const salesOrderDuplicateContract = defineRoute({
  id: "salesOrders.duplicate",
  method: "POST",
  path: "/api/v1/sales-orders/:id/duplicate",
  ...ORDER_WRITE,
  status: 201,
  params: IdParams,
  summary: "A new draft with the same customer and items, priced as of today",
  response: z.object({ id: IdSchema, number: z.string() }),
});

export const salesOrderFromQuotationContract = defineRoute({
  id: "salesOrders.fromQuotation",
  method: "POST",
  path: "/api/v1/sales-orders/from-quotation/:id",
  ...ORDER_WRITE,
  permission: ["sales_orders.manage"],
  status: CREATED_OR_REPLAYED,
  params: IdParams,
  body: z.object({
    shipFromLocationId: IdSchema.nullable().optional(),
    customerPo: z.string().trim().max(40).nullable().optional(),
    deliveryAddress: z.string().trim().max(1000).nullable().optional(),
    promisedOn: Day.nullable().optional(),
    invoiceMode: InvoiceMode.default("per_delivery"),
    reserveStock: z.boolean().default(true),
    contactId: IdSchema.nullable().optional(),
    requestKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/).nullable().optional(),
  }),
  summary: "Convert a quotation or pro forma invoice into a draft sales order",
  description: "The order takes the quotation's frozen lines and prices. One order per quotation: a second call answers the first (`replayed`). The quotation needs a customer and must be open (sent or accepted).",
  response: z.object({ id: IdSchema, number: z.string(), replayed: z.boolean() }),
});

export const salesOrderDeliveryOptionsContract = defineRoute({
  id: "salesOrders.deliveryOptions",
  method: "GET",
  path: "/api/v1/sales-orders/:id/delivery-options",
  auth: MEMBER,
  permission: "sales_orders.deliver",
  rateLimit: { action: "sales-orders:read", preset: "browse" },
  tags: ["sales-orders"],
  params: IdParams,
  summary: "What a new delivery can take: per line what is left, what is here, and from where",
  response: z.object({
    fromLocationId: IdSchema,
    warehouses: z.array(z.object({ id: IdSchema, name: z.string(), kind: z.string() })),
    lines: z.array(z.object({ orderLineId: IdSchema, productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), sku: z.string().nullable(), left: Quantity, available: Quantity, bin: z.string().nullable() })),
  }),
});

export const deliveryCreateContract = defineRoute({
  id: "deliveries.create",
  method: "POST",
  path: "/api/v1/sales-orders/:id/deliveries",
  ...DELIVER,
  status: CREATED_OR_REPLAYED,
  params: IdParams,
  body: z.object({
    fromLocationId: IdSchema.nullable().optional(),
    lines: z.array(z.object({ orderLineId: IdSchema, qty: decimalIn("quantity", { gt: 0 }) })).min(1).max(300),
    method: Method.default("pickup"),
    deliveryOn: Day.nullable().optional(),
    driverId: IdSchema.nullable().optional().describe("Our delivery: the staff member driving."),
    note: z.string().trim().max(1000).nullable().optional(),
    backorderRest: z.boolean().default(true).describe("False: once this delivery has left the order is closed and the rest is not delivered."),
    requestKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/).nullable().optional(),
  }),
  summary: "Plan a delivery (ready): sets units aside, moves nothing",
  description: "Refused over what is left, or over what is here (`Only 6 here`) unless the member holds `inventory.sell_negative`.",
  response: z.object({ id: IdSchema, number: z.string(), replayed: z.boolean() }),
});

export const salesOrderInvoiceContract = defineRoute({
  id: "salesOrders.invoice",
  method: "POST",
  path: "/api/v1/sales-orders/:id/invoice",
  auth: MEMBER,
  permission: ["sales_orders.manage", "sales.create"],
  permissionMode: "all",
  rateLimit: { action: "sales-orders:invoice", preset: "moderate" },
  tags: ["sales-orders"],
  status: 201,
  params: IdParams,
  body: z.object({ deliveryIds: z.array(IdSchema).max(100).optional().describe("Per-delivery orders: only these; default every delivery that left and has no invoice.") }),
  summary: "Invoice what has been delivered, as a credit sale",
  description: "Per delivery: one sale each. At the end: one sale for all, once the order is delivered or closed. The stock already left with the deliveries: the sale moves none.",
  response: z.object({ invoices: z.array(z.object({ saleId: IdSchema, number: z.string(), total: Money, deliveryIds: z.array(IdSchema), replayed: z.boolean() })) }),
});

export const deliveryListContract = defineRoute({
  id: "deliveries.list",
  method: "GET",
  path: "/api/v1/deliveries",
  ...ORDER_READ,
  querystring: listQuery({
    status: z.union([z.enum(["open", "all"]), DeliveryStatus]).default("open").describe("`open`: ready and on the way."),
    orderId: IdSchema.optional(),
    search: z.string().trim().max(200).optional(),
  }),
  summary: "Deliveries, newest first",
  response: listPage(DeliverySummarySchema),
});

export const SalesDeliverySchema = component(
  "SalesDelivery",
  DeliverySummarySchema.extend({
    note: z.string().nullable(),
    receivedBy: z.string().nullable(),
    signature: z.string().nullable().describe("A PNG data URL."),
    proofFiles: z.array(z.object({ name: z.string(), url: z.string() })),
    proofNote: z.string().nullable(),
    dispatchedAt: InstantSchema.nullable(),
    deliveredAt: InstantSchema.nullable(),
    cancelledAt: InstantSchema.nullable(),
    customerId: IdSchema,
    closesOrder: z.boolean(),
    deliverTo: z.string().nullable().describe("The order's delivery address."),
    customerPo: z.string().nullable(),
    businessName: z.string().describe("Who issued the note (the business's name; the legal header of COM-CO2 once companies land)."),
    stillToCome: z.array(z.object({ name: z.string(), qty: Quantity })).describe("Per order line what is neither delivered nor on this delivery: the foot of the printed note."),
    lines: z.array(z.object({ id: IdSchema, orderLineId: IdSchema, productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), sku: z.string().nullable(), qty: Quantity, bin: z.string().nullable() })),
    actions: z.array(z.string()).describe("dispatch (our delivery, courier), handOver (pickup), markDelivered, cancel."),
    history: HistorySchema,
  }),
  "A delivery with its lines, proof and history (CG3 W3-T9).",
);

export const deliveryGetContract = defineRoute({
  id: "deliveries.get",
  method: "GET",
  path: "/api/v1/deliveries/:id",
  ...ORDER_READ,
  params: IdParams,
  summary: "A delivery",
  response: SalesDeliverySchema,
});

const ProofBody = z.object({
  receivedBy: z.string().trim().max(200).nullable().optional(),
  signature: z.string().max(300_000).nullable().optional().describe("A small PNG data URL from the signature pad."),
  files: z.array(z.object({ name: z.string().trim().min(1).max(200), url: z.string().trim().min(1).max(600) })).max(10).optional(),
  note: z.string().trim().max(1000).nullable().optional(),
});

export const deliveryDispatchContract = defineRoute({
  id: "deliveries.dispatch",
  method: "POST",
  path: "/api/v1/deliveries/:id/dispatch",
  ...DELIVER,
  auth: ["member", "operator"] as const, // CG3 W4-J2 (W4-T13): a rider on a paired phone (AND-M8) confirms with the cashier token
  params: IdParams,
  body: ProofBody,
  idempotency: "optional",
  bodyLimit: 512 * 1024,
  summary: "The goods leave: stock moves, the order's lines count them delivered",
  description: "A pickup is handed over in the same step (delivered; proof optional here). Our delivery and a courier go `on_the_way` until `deliveries.markDelivered`. Stock moves once, whatever the retries. 409 `INSUFFICIENT_STOCK` with the shortages when a line is more than is here.",
  response: z.object({ id: IdSchema, status: z.enum(["on_the_way", "delivered"]), orderStatus: OrderStatus }),
});

export const deliveryMarkDeliveredContract = defineRoute({
  id: "deliveries.markDelivered",
  method: "POST",
  path: "/api/v1/deliveries/:id/mark-delivered",
  ...DELIVER,
  auth: ["member", "operator"] as const, // CG3 W4-J2 (W4-T13): a rider on a paired phone (AND-M8) confirms with the cashier token
  params: IdParams,
  body: ProofBody.extend({ receivedBy: z.string().trim().min(1).max(200) }),
  bodyLimit: 512 * 1024,
  summary: "Confirm a delivery with its proof",
  description: "Who received it (required), the signature and photos. Only a delivery `on_the_way`.",
  response: z.object({ id: IdSchema, status: z.literal("delivered") }),
});

export const deliveryCancelContract = defineRoute({
  id: "deliveries.cancel",
  method: "POST",
  path: "/api/v1/deliveries/:id/cancel",
  ...DELIVER,
  auth: ["member", "operator"] as const, // CG3 W4-J2 (W4-T13): a rider on a paired phone (AND-M8) confirms with the cashier token
  params: IdParams,
  summary: "Cancel a delivery that has not left",
  description: "Its units go back to the order to deliver later. 409 `SALES_ORDER_DELIVERY` once it has left.",
  response: z.object({ id: IdSchema, status: z.literal("cancelled") }),
});

const BackorderGroupSchema = z.object({
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  name: z.string(),
  sku: z.string().nullable(),
  waiting: Quantity,
  orders: z.number().int(),
  inStock: Quantity,
  incoming: z.object({ qty: Quantity, poNumber: z.string(), expectedOn: Day.nullable() }).nullable(),
  rows: z.array(z.object({ orderId: IdSchema, orderNumber: z.string(), orderLineId: IdSchema, customerName: z.string(), waiting: Quantity, promisedOn: Day.nullable(), ageDays: z.number().int(), canDeliver: z.boolean(), locationId: IdSchema })),
});

export const salesOrderBackordersContract = defineRoute({
  id: "salesOrderBackorders.list",
  method: "GET",
  path: "/api/v1/sales-order-backorders",
  ...ORDER_READ,
  querystring: z.object({ search: z.string().trim().max(200).optional(), locationId: IdSchema.optional(), readyOnly: z.coerce.boolean().default(false) }),
  summary: "What customers are waiting for, by product",
  description: "Oldest promise first. `incoming` is the soonest open purchase order for the product; a row `canDeliver` when the branch has the units free.",
  response: z.object({ groups: z.array(BackorderGroupSchema) }),
});

// ── Warehouses ──────────────────────────────────────────────────────────────

const WarehouseRowSchema = z.object({
  id: IdSchema,
  name: z.string(),
  isActive: z.boolean(),
  parentLocationId: IdSchema.nullable(),
  parentName: z.string().nullable(),
  serves: z.array(z.object({ id: IdSchema, name: z.string() })),
  zones: z.number().int(),
  bins: z.number().int(),
  stockValue: Money.nullable().describe("Only with `products.view_cost`."),
});

const WarehouseBody = z.object({
  name: z.string().trim().min(1).max(120),
  parentLocationId: IdSchema.describe("The branch it sits under."),
  servesLocationIds: z.array(IdSchema).max(50).default([]).describe("Other branches it sends stock to."),
  address: z.string().trim().max(500).nullable().optional(),
});

export const warehouseListContract = defineRoute({
  id: "warehouses.list",
  method: "GET",
  path: "/api/v1/warehouses",
  ...WH_READ,
  querystring: z.object({ search: z.string().trim().max(200).optional(), branchId: IdSchema.optional(), includeOff: z.coerce.boolean().default(false) }),
  summary: "Warehouses, grouped by the branch they sit under",
  response: z.object({
    groups: z.array(z.object({ branchId: IdSchema.nullable(), branchName: z.string(), warehouses: z.array(WarehouseRowSchema) })),
    branches: z.array(z.object({ id: IdSchema, name: z.string() })),
    total: z.number().int(),
    currency: z.string(),
  }),
});

export const warehouseCreateContract = defineRoute({
  id: "warehouses.create",
  method: "POST",
  path: "/api/v1/warehouses",
  ...WH_WRITE,
  status: 201,
  body: WarehouseBody,
  summary: "Make a warehouse under a branch",
  description: "A place of kind `warehouse` that holds stock like a branch. 400 on a name already used by a warehouse.",
  response: z.object({ id: IdSchema }),
});

const ZoneSchema = z.object({ id: IdSchema, code: z.string(), name: z.string(), isActive: z.boolean(), bins: z.number().int() });

export const WarehouseSchema = component(
  "Warehouse",
  z.object({
    id: IdSchema,
    name: z.string(),
    isActive: z.boolean(),
    address: z.string().nullable(),
    parentLocationId: IdSchema.nullable(),
    parentName: z.string().nullable(),
    serves: z.array(z.object({ id: IdSchema, name: z.string() })),
    stats: z.object({ zones: z.number().int(), bins: z.number().int(), binsInUse: z.number().int(), stockValue: Money.nullable() }),
    currency: z.string(),
    zones: z.array(ZoneSchema),
  }),
  "A warehouse with its zones and figures (CG3 W3-T9, G6.7).",
);

export const warehouseGetContract = defineRoute({
  id: "warehouses.get",
  method: "GET",
  path: "/api/v1/warehouses/:id",
  ...WH_READ,
  params: IdParams,
  summary: "A warehouse",
  response: WarehouseSchema,
});

export const warehouseUpdateContract = defineRoute({
  id: "warehouses.update",
  method: "PUT",
  path: "/api/v1/warehouses/:id",
  ...WH_WRITE,
  params: IdParams,
  body: WarehouseBody,
  summary: "Save a warehouse",
  response: z.object({ id: IdSchema }),
});

export const warehouseActiveContract = defineRoute({
  id: "warehouses.active",
  method: "POST",
  path: "/api/v1/warehouses/:id/active",
  ...WH_WRITE,
  params: IdParams,
  body: z.object({ active: z.boolean() }),
  summary: "Turn a warehouse on or off",
  description: "Off only while it holds no stock (409 `CONFLICT`).",
  response: z.object({ id: IdSchema, isActive: z.boolean() }),
});

export const warehouseZoneCreateContract = defineRoute({
  id: "warehouses.zones.create",
  method: "POST",
  path: "/api/v1/warehouses/:id/zones",
  ...WH_WRITE,
  status: 201,
  params: IdParams,
  body: z.object({ code: z.string().trim().min(1).max(20), name: z.string().trim().min(1).max(120) }),
  summary: "Add a zone to a warehouse",
  response: z.object({ id: IdSchema }),
});

export const warehouseZoneUpdateContract = defineRoute({
  id: "warehouses.zones.update",
  method: "PUT",
  path: "/api/v1/warehouse-zones/:id",
  ...WH_WRITE,
  params: IdParams,
  body: z.object({ name: z.string().trim().min(1).max(120).optional(), isActive: z.boolean().optional() }),
  summary: "Rename a zone or turn it off",
  response: z.object({ id: IdSchema }),
});

const BinSchema = z.object({ id: IdSchema, code: z.string(), type: z.enum(["shelf", "pallet", "floor"]), isActive: z.boolean(), state: z.enum(["empty", "in_use", "off"]), products: z.number().int(), units: Quantity });

export const warehouseBinListContract = defineRoute({
  id: "warehouses.bins.list",
  method: "GET",
  path: "/api/v1/warehouses/:id/bins",
  ...WH_READ,
  params: IdParams,
  querystring: z.object({ zoneId: IdSchema.optional(), search: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(500).default(100) }),
  summary: "A warehouse's bins with what sits in each",
  response: z.object({ items: z.array(BinSchema), total: z.number().int() }),
});

const PartRange = z.object({ from: z.string().trim().max(10), to: z.string().trim().max(10) });
const AddBinsBody = z.object({
  zoneId: IdSchema,
  pattern: z.object({
    prefix: z.string().trim().min(1).max(20),
    aisles: PartRange,
    levels: PartRange,
    positions: PartRange.nullable().optional(),
    separator: z.string().max(3).default("-"),
  }),
  type: z.enum(["shelf", "pallet", "floor"]).default("shelf"),
});

export const warehouseBinPreviewContract = defineRoute({
  id: "warehouses.bins.preview",
  method: "POST",
  path: "/api/v1/warehouses/:id/bins/preview",
  ...WH_READ,
  permission: "settings.inventory",
  params: IdParams,
  body: AddBinsBody,
  summary: "What the Add bins dialog would make",
  description: "How many, the first codes and how many exist already (they are skipped). 400 over 2,000 in one run.",
  response: z.object({ total: z.number().int(), sample: z.array(z.string()), skipped: z.number().int(), first: z.string().nullable(), last: z.string().nullable() }),
});

export const warehouseBinAddContract = defineRoute({
  id: "warehouses.bins.add",
  method: "POST",
  path: "/api/v1/warehouses/:id/bins",
  ...WH_WRITE,
  status: 201,
  params: IdParams,
  body: AddBinsBody,
  summary: "Add bins from a pattern",
  description: "A code that exists is skipped, never duplicated.",
  response: z.object({ created: z.number().int(), skipped: z.number().int() }),
});

export const warehouseBinUpdateContract = defineRoute({
  id: "warehouses.bins.update",
  method: "PUT",
  path: "/api/v1/bins/:id",
  ...WH_WRITE,
  params: IdParams,
  body: z.object({ code: z.string().trim().min(1).max(40).optional(), type: z.enum(["shelf", "pallet", "floor"]).optional(), isActive: z.boolean().optional() }),
  summary: "Rename, retype or turn off a bin",
  description: "A bin that holds units cannot be renamed or turned off (409 `CONFLICT`): move the stock first.",
  response: z.object({ id: IdSchema }),
});

export const warehouseBinContentsContract = defineRoute({
  id: "warehouses.bins.contents",
  method: "GET",
  path: "/api/v1/bins/:id/contents",
  ...WH_READ,
  params: IdParams,
  summary: "What sits in a bin",
  response: z.object({ code: z.string(), items: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), sku: z.string().nullable(), onHand: Quantity, lastMovementAt: InstantSchema.nullable() })) }),
});

export const placeOptionsContract = defineRoute({
  id: "warehouses.places",
  method: "GET",
  path: "/api/v1/stock-places",
  auth: MEMBER,
  permission: ["inventory.view", "sales_orders.view", "purchasing.create"],
  rateLimit: { action: "warehouses:read", preset: "browse" },
  tags: ["warehouses"],
  summary: "Branches and warehouses that hold stock (for Deliver to and Ship from)",
  description: "Each with its parent branch, so a picker can group them.",
  response: z.object({ items: z.array(z.object({ id: IdSchema, name: z.string(), kind: z.string(), parentId: IdSchema.nullable(), parentName: z.string().nullable() })) }),
});

export const repCommissionContract = defineRoute({
  id: "salesOrderReps.commission",
  method: "GET",
  path: "/api/v1/sales-order-reps/commission",
  auth: MEMBER,
  permission: "hr.view_pay",
  rateLimit: { action: "sales-orders:read", preset: "browse" },
  tags: ["sales-orders"],
  querystring: z.object({ from: Day, to: Day, repId: IdSchema.optional() }),
  summary: "What account reps earned on their customers' sales",
  description: "By the `Account rep` commission rules in force on each sale's day; a return takes back what its sale earned. Sales are counted by their customer's account rep today.",
  response: z.object({ items: z.array(z.object({ repId: IdSchema, sales: Money, returns: Money, commission: Money })) }),
});

// ── The order form's reads ──────────────────────────────────────────────────

const FORM_READ = { auth: MEMBER, permission: ["sales_orders.manage", "sales_orders.view"], rateLimit: { action: "sales-orders:read", preset: "browse" }, tags: ["sales-orders"] } as const;

export const salesOrderFormContract = defineRoute({
  id: "salesOrders.form",
  method: "GET",
  path: "/api/v1/sales-orders-form",
  ...FORM_READ,
  summary: "Options for the order form: branches, places stock is held, staff who can be a rep",
  response: z.object({
    currency: z.string(),
    branches: z.array(z.object({ id: IdSchema, name: z.string() })),
    places: z.array(z.object({ id: IdSchema, name: z.string(), kind: z.string(), parentName: z.string().nullable() })),
    reps: z.array(z.object({ id: IdSchema, name: z.string() })),
  }),
});

export const salesOrderCustomersContract = defineRoute({
  id: "salesOrders.customers",
  method: "GET",
  path: "/api/v1/sales-orders-form/customers",
  ...FORM_READ,
  querystring: z.object({ q: z.string().trim().min(1).max(200), limit: z.coerce.number().int().min(1).max(50).default(15) }),
  summary: "Find a customer for an order",
  response: z.object({ items: z.array(z.object({ id: IdSchema, name: z.string(), company: z.string().nullable(), phone: z.string().nullable(), accountRepId: IdSchema.nullable(), creditLimit: Money, balanceDue: Money })) }),
});

export const salesOrderProductsContract = defineRoute({
  id: "salesOrders.products",
  method: "GET",
  path: "/api/v1/sales-orders-form/products",
  ...FORM_READ,
  querystring: z.object({ q: z.string().trim().min(1).max(200), limit: z.coerce.number().int().min(1).max(50).default(15) }),
  summary: "Find a product for an order",
  response: z.object({ items: z.array(z.object({ id: IdSchema, name: z.string(), sku: z.string().nullable(), price: Money, variants: z.array(z.object({ id: IdSchema, name: z.string() })), packs: z.array(z.object({ id: IdSchema, name: z.string(), symbol: z.string(), factor: z.number() })).optional().describe("BT Wholesale QA (posmic D-804): the packs it is sold in.") })) }),
});

export const salesOrderPreviewContract = defineRoute({
  id: "salesOrders.preview",
  method: "POST",
  path: "/api/v1/sales-orders-form/preview",
  auth: MEMBER,
  permission: ["sales_orders.manage"],
  rateLimit: { action: "sales-orders:preview", preset: "lenient" },
  tags: ["sales-orders"],
  body: z.object({ locationId: IdSchema, shipFromLocationId: IdSchema.nullable().optional(), customerId: IdSchema, lines: z.array(LineInput).min(1).max(300) }),
  summary: "Price the lines as the order will be and say what can be held",
  description: "Writes nothing. Totals are the server's; per line `stock` says what the ship-from place has, what the order would hold and what would be back-ordered.",
  response: z.object({
    currency: z.string(),
    subtotal: Money,
    discountTotal: Money,
    taxTotal: Money,
    total: Money,
    overCreditBy: Money,
    lines: z.array(z.object({ unitPrice: Money, amount: Money, taxAmount: Money, priceSource: z.string(), stock: z.object({ tracked: z.boolean(), available: Quantity, willHold: Quantity, backordered: Quantity }) })),
  }),
});

export const SALES_ORDERS_CONTRACTS = [
  salesOrderFormContract,
  salesOrderCustomersContract,
  salesOrderProductsContract,
  salesOrderPreviewContract,
  salesOrderListContract,
  salesOrderFromQuotationContract,
  salesOrderGetContract,
  salesOrderCreateContract,
  salesOrderUpdateContract,
  salesOrderConfirmContract,
  salesOrderCloseContract,
  salesOrderCancelContract,
  salesOrderReleaseContract,
  salesOrderDuplicateContract,
  salesOrderDeliveryOptionsContract,
  deliveryCreateContract,
  salesOrderInvoiceContract,
  deliveryListContract,
  deliveryGetContract,
  deliveryDispatchContract,
  deliveryMarkDeliveredContract,
  deliveryCancelContract,
  salesOrderBackordersContract,
  warehouseListContract,
  warehouseCreateContract,
  warehouseGetContract,
  warehouseUpdateContract,
  warehouseActiveContract,
  warehouseZoneCreateContract,
  warehouseZoneUpdateContract,
  warehouseBinListContract,
  warehouseBinPreviewContract,
  warehouseBinAddContract,
  warehouseBinUpdateContract,
  warehouseBinContentsContract,
  placeOptionsContract,
  repCommissionContract,
] as const;
