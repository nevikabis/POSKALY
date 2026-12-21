import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, jsonb, text, unique, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, cost, idPk, table, idRef, money, qty, rate, timestamps } from "../columns";
import { locations, products, productVariants } from "./catalog";
import { users as staff } from "./identity";
import { customers } from "./parties";
import { costCentres } from "./cost-centres";
import { deliveries } from "./sales-orders";
import { sales } from "./sales";

/**
 * BT Wave 1 Lane H, Hardware (D-776; docs/business-types/08-hardware.md, 00-shared-foundations.md rows charges, project,
 * vehicle, max, weights).
 *
 * - `stock_pieces` / `cut_jobs` (type-only, `hardware.cut_pieces`): the physical pieces of a length item (a 6 m pipe, a
 *   2.4 m board), each with its own code (`PC-…`) and length, registered against the metres already on hand. A cut job
 *   (`CUT-…`) takes one piece and leaves its cuts and the remnant as new pieces the shop can find by length; the saw loss
 *   and the wastage leave stock through the single stock writer (an adjustment, key `cut:<job>`); the metres of the
 *   cuts never move: a sale of a cut piece moves them, as any sale does. A piece is never deleted: cut up, sold, scrapped
 *   or voided (a reversed cut). A returned length comes back as a piece of its own.
 * - `invoice_charges` (shared, "charges"): a document's typed charge (transport, loading, cutting, other). On a till sale
 *   it rides on the sale's own custom line (the sale writer prices, taxes and rounds it, the receipt prints it); a
 *   quotation's or a sales order's are the document's planned charges. Its reversal is the line's return or the sale's
 *   void (worked out when read), or a planned charge voided. Never a purchase's landed cost (that is the receipt's).
 * - `weigh_slips` (shared, "weights"): the printed weighment of a weighed sale line (D-768's gross, tare and net), with the
 *   weight the customer was quoted and what the actual weight changed in the price; one per sale line, prints counted.
 * - `customer_projects`, `project_links`, `project_costs` (shared, "project"): a customer's job (a building site) and the
 *   documents that belong to it (quotation, sales order, delivery, sale, payment), with its own costs; its statement reads
 *   them. A document belongs to one project.
 * - `delivery_vehicles`, `delivery_vehicle_assignments` (shared, "vehicle"): the shop's trucks and vans and which one (and
 *   which driver) takes a delivery. Not a customer's vehicle (Auto Parts').
 * - `max_stock_levels`, `overstock_alerts` (shared, "max"): the most of an item a branch should hold, and the alert a
 *   receipt or a transfer that takes it above raises (once per item, branch and day).
 */

export const STOCK_PIECE_STATUSES = ["in_stock", "cut", "sold", "scrapped", "void"] as const;
export type StockPieceStatus = (typeof STOCK_PIECE_STATUSES)[number];
export const STOCK_PIECE_SOURCES = ["registered", "cut", "remnant", "return"] as const;
export type StockPieceSource = (typeof STOCK_PIECE_SOURCES)[number];
export const CUT_JOB_STATUSES = ["done", "reversed"] as const;
export type CutJobStatus = (typeof CUT_JOB_STATUSES)[number];

export const INVOICE_CHARGE_CODES = ["transport", "loading", "cutting", "other"] as const;
export type InvoiceChargeCode = (typeof INVOICE_CHARGE_CODES)[number];
export const INVOICE_CHARGE_DOC_KINDS = ["sale", "quotation", "sales_order"] as const;
export type InvoiceChargeDocKind = (typeof INVOICE_CHARGE_DOC_KINDS)[number];
export const INVOICE_CHARGE_STATUSES = ["active", "void"] as const;
export type InvoiceChargeStatus = (typeof INVOICE_CHARGE_STATUSES)[number];

export const WEIGH_SLIP_STATUSES = ["active", "void"] as const;
export type WeighSlipStatus = (typeof WEIGH_SLIP_STATUSES)[number];

export const PROJECT_STATUSES = ["open", "completed", "closed", "cancelled"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];
export const PROJECT_DOC_KINDS = ["quotation", "sales_order", "delivery", "sale", "payment"] as const;
export type ProjectDocKind = (typeof PROJECT_DOC_KINDS)[number];
export const PROJECT_COST_KINDS = ["material", "labour", "transport", "equipment", "other"] as const;
export type ProjectCostKind = (typeof PROJECT_COST_KINDS)[number];
export const PROJECT_COST_STATUSES = ["active", "void"] as const;
export type ProjectCostStatus = (typeof PROJECT_COST_STATUSES)[number];

export const DELIVERY_VEHICLE_STATUSES = ["active", "maintenance", "retired"] as const;
export type DeliveryVehicleStatus = (typeof DELIVERY_VEHICLE_STATUSES)[number];
export const DELIVERY_ASSIGNMENT_STATUSES = ["assigned", "released"] as const;
export type DeliveryAssignmentStatus = (typeof DELIVERY_ASSIGNMENT_STATUSES)[number];

export const OVERSTOCK_ALERT_STATUSES = ["open", "seen"] as const;
export type OverstockAlertStatus = (typeof OVERSTOCK_ALERT_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const cutJobs = table(
  "cut_jobs",
  {
    _id: idPk(),
    /** `CUT-000012`, taken inside the job's transaction. */
    number: varchar({ length: 40 }).notNull(),
    status: text().$type<CutJobStatus>().notNull().default("done"),
    /** The piece cut (it becomes `cut`; a reversal puts it back `in_stock`). */
    pieceId: idRef().notNull(),
    productId: idRef().notNull(),
    variantId: idRef(),
    locationId: idRef().notNull(),
    /** The piece's length before the cut. */
    startLength: qty().notNull(),
    /** The lengths cut, in order. */
    cuts: jsonb().$type<number[]>().notNull(),
    cutTotal: qty().notNull(),
    /** The blade's kerf over every cut. */
    sawLoss: qty().notNull().default(0),
    /** An offcut too short to keep (the remnant below the shop's least kept length, or one thrown away). */
    wastage: qty().notNull().default(0),
    /** What is left, kept as its own piece (0: none kept). */
    remnant: qty().notNull().default(0),
    remnantPieceId: idRef(),
    /** The fee for the cutting, carried to the sale as a `cutting` charge by the till. */
    cuttingFee: money().notNull().default(0),
    /** The sale its cuts were for, when known (the till links it). */
    saleId: idRef(),
    note: varchar({ length: 500 }),
    /** The stock writer's call key for the saw loss and the wastage (`cut:<id>`); null: nothing left stock. */
    stockKey: varchar({ length: 100 }),
    requestKey: varchar({ length: 100 }),
    createdBy: idRef(),
    reversedAt: at(),
    reversedBy: idRef(),
    reverseReason: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    check("cut_jobs_status_check", oneOf(t.status, CUT_JOB_STATUSES)),
    check("cut_jobs_cuts_check", sql`jsonb_typeof(${t.cuts}) = 'array' and jsonb_array_length(${t.cuts}) between 1 and 50`),
    check("cut_jobs_amounts_check", sql`${t.startLength} > 0 and ${t.cutTotal} > 0 and ${t.sawLoss} >= 0 and ${t.wastage} >= 0 and ${t.remnant} >= 0 and ${t.cuttingFee} >= 0`),
    check("cut_jobs_balance_check", sql`${t.startLength} = ${t.cutTotal} + ${t.sawLoss} + ${t.wastage} + ${t.remnant}`),
    uniqueIndex("cut_jobs_number_key").on(t.number),
    uniqueIndex("cut_jobs_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("cut_jobs_piece_idx").on(t.pieceId),
    index("cut_jobs_product_idx").on(t.productId, t.createdAt.desc().nullsFirst()),
    index("cut_jobs_sale_idx").on(t.saleId).where(sql`${t.saleId} is not null`),
    foreignKey({ name: "cut_jobs_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "cut_jobs_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "cut_jobs_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
  ],
);

export const stockPieces = table(
  "stock_pieces",
  {
    _id: idPk(),
    /** `PC-000031`, the code written on the piece. */
    code: varchar({ length: 40 }).notNull(),
    productId: idRef().notNull(),
    variantId: idRef(),
    locationId: idRef().notNull(),
    /** The piece's length now, in the item's unit (metres, feet). */
    length: qty().notNull(),
    status: text().$type<StockPieceStatus>().notNull().default("in_stock"),
    source: text().$type<StockPieceSource>().notNull().default("registered"),
    /** The piece it was cut from or returned against. */
    parentPieceId: idRef(),
    /** The cut that made it (`cut`, `remnant`) or cut it up (`cut` status). */
    cutJobId: idRef(),
    saleId: idRef(),
    saleLineId: idRef(),
    /** The return that brought it back (`source` `return`). */
    returnId: idRef(),
    bin: varchar({ length: 40 }),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    soldAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("stock_pieces_status_check", oneOf(t.status, STOCK_PIECE_STATUSES)),
    check("stock_pieces_source_check", oneOf(t.source, STOCK_PIECE_SOURCES)),
    check("stock_pieces_length_check", sql`${t.length} > 0`),
    check("stock_pieces_parent_check", sql`${t.parentPieceId} is null or ${t.parentPieceId} <> ${t._id}`),
    check("stock_pieces_sold_check", sql`${t.status} <> 'sold' or ${t.saleId} is not null`),
    uniqueIndex("stock_pieces_code_key").on(t.code),
    index("stock_pieces_find_idx").on(t.productId, t.locationId, t.status, t.length),
    index("stock_pieces_sale_line_idx").on(t.saleLineId).where(sql`${t.saleLineId} is not null`),
    index("stock_pieces_cut_job_idx").on(t.cutJobId).where(sql`${t.cutJobId} is not null`),
    foreignKey({ name: "stock_pieces_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "stock_pieces_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
    foreignKey({ name: "stock_pieces_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "stock_pieces_parent_id_fkey", columns: [t.parentPieceId], foreignColumns: [t._id] }),
    foreignKey({ name: "stock_pieces_cut_job_id_fkey", columns: [t.cutJobId], foreignColumns: [cutJobs._id] }),
    foreignKey({ name: "stock_pieces_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
  ],
);

export const invoiceCharges = table(
  "invoice_charges",
  {
    _id: idPk(),
    docKind: text().$type<InvoiceChargeDocKind>().notNull(),
    docId: idRef().notNull(),
    /** A sale's charge: the sale's own custom line that carries it (its price, tax, rounding and return). */
    saleLineId: idRef(),
    code: text().$type<InvoiceChargeCode>().notNull(),
    label: varchar({ length: 200 }).notNull(),
    /** Before tax. */
    amount: money().notNull(),
    taxRate: rate(),
    tax: money().notNull().default(0),
    total: money().notNull(),
    /** A cutting charge's cut job. */
    cutJobId: idRef(),
    status: text().$type<InvoiceChargeStatus>().notNull().default("active"),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    voidedAt: at(),
    voidedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("invoice_charges_doc_kind_check", oneOf(t.docKind, INVOICE_CHARGE_DOC_KINDS)),
    check("invoice_charges_code_check", oneOf(t.code, INVOICE_CHARGE_CODES)),
    check("invoice_charges_status_check", oneOf(t.status, INVOICE_CHARGE_STATUSES)),
    check("invoice_charges_amounts_check", sql`${t.amount} >= 0 and ${t.tax} >= 0 and ${t.total} >= 0`),
    check("invoice_charges_sale_line_check", sql`(${t.docKind} = 'sale') = (${t.saleLineId} is not null)`),
    uniqueIndex("invoice_charges_sale_line_key").on(t.saleLineId).where(sql`${t.saleLineId} is not null`),
    index("invoice_charges_doc_idx").on(t.docKind, t.docId),
    index("invoice_charges_code_idx").on(t.code, t.createdAt),
  ],
);

export const weighSlips = table(
  "weigh_slips",
  {
    _id: idPk(),
    /** `WS-000007`. */
    number: varchar({ length: 40 }).notNull(),
    saleId: idRef().notNull(),
    saleLineId: idRef().notNull(),
    productId: idRef(),
    itemName: varchar({ length: 500 }).notNull(),
    unitSymbol: varchar({ length: 40 }).notNull(),
    /** The weight the customer was quoted (a quotation's or typed); null: none quoted. */
    quotedQty: qty(),
    /** The line's own reading (D-768): gross, tare, net (the line's `qty`). */
    grossQty: qty().notNull(),
    tareQty: qty().notNull().default(0),
    netQty: qty().notNull(),
    unitPrice: cost().notNull(),
    /** The quoted weight at the line's price (null: none quoted). */
    quotedAmount: money(),
    /** The line's amount: the actual weight's. */
    actualAmount: money().notNull(),
    vehicleId: idRef(),
    vehicleNumber: varchar({ length: 40 }),
    deliveryId: idRef(),
    note: varchar({ length: 500 }),
    status: text().$type<WeighSlipStatus>().notNull().default("active"),
    printCount: integer().notNull().default(0),
    lastPrintedAt: at(),
    issuedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("weigh_slips_status_check", oneOf(t.status, WEIGH_SLIP_STATUSES)),
    check("weigh_slips_weights_check", sql`${t.grossQty} > 0 and ${t.tareQty} >= 0 and ${t.tareQty} < ${t.grossQty} and ${t.netQty} = ${t.grossQty} - ${t.tareQty}`),
    check("weigh_slips_quoted_check", sql`(${t.quotedQty} is null) = (${t.quotedAmount} is null) and (${t.quotedQty} is null or ${t.quotedQty} > 0)`),
    check("weigh_slips_print_count_check", sql`${t.printCount} >= 0`),
    uniqueIndex("weigh_slips_number_key").on(t.number),
    uniqueIndex("weigh_slips_sale_line_key").on(t.saleLineId),
    index("weigh_slips_sale_idx").on(t.saleId),
    foreignKey({ name: "weigh_slips_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
  ],
);

export const customerProjects = table(
  "customer_projects",
  {
    _id: idPk(),
    /** `PRJ-000004`. */
    number: varchar({ length: 40 }).notNull(),
    customerId: idRef().notNull(),
    name: varchar({ length: 200 }).notNull(),
    siteAddress: varchar({ length: 500 }),
    status: text().$type<ProjectStatus>().notNull().default("open"),
    /** What the customer agreed to spend (for reading; nothing is refused above it). */
    budget: money(),
    startOn: date({ mode: "string" }),
    endOn: date({ mode: "string" }),
    /** The books' cost centre the project's expenses are read by (optional). */
    costCentreId: idRef(),
    note: varchar({ length: 1000 }),
    createdBy: idRef(),
    closedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("customer_projects_status_check", oneOf(t.status, PROJECT_STATUSES)),
    check("customer_projects_budget_check", sql`${t.budget} is null or ${t.budget} >= 0`),
    check("customer_projects_days_check", sql`${t.endOn} is null or ${t.startOn} is null or ${t.endOn} >= ${t.startOn}`),
    uniqueIndex("customer_projects_number_key").on(t.number),
    index("customer_projects_customer_idx").on(t.customerId, t.status),
    foreignKey({ name: "customer_projects_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "customer_projects_cost_centre_id_fkey", columns: [t.costCentreId], foreignColumns: [costCentres._id] }),
  ],
);

export const projectLinks = table(
  "project_links",
  {
    _id: idPk(),
    projectId: idRef().notNull(),
    docKind: text().$type<ProjectDocKind>().notNull(),
    docId: idRef().notNull(),
    linkedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("project_links_doc_kind_check", oneOf(t.docKind, PROJECT_DOC_KINDS)),
    uniqueIndex("project_links_doc_key").on(t.docKind, t.docId),
    index("project_links_project_idx").on(t.projectId, t.docKind),
    foreignKey({ name: "project_links_project_id_fkey", columns: [t.projectId], foreignColumns: [customerProjects._id] }),
  ],
);

export const projectCosts = table(
  "project_costs",
  {
    _id: idPk(),
    projectId: idRef().notNull(),
    kind: text().$type<ProjectCostKind>().notNull().default("other"),
    day: date({ mode: "string" }).notNull(),
    description: varchar({ length: 300 }).notNull(),
    amount: money().notNull(),
    status: text().$type<ProjectCostStatus>().notNull().default("active"),
    // BT Catering C3 (D-807): what wrote the cost (a catering production run, …); one cost per source, ever (addProjectCostOnceInTx; a voided one is not written again).
    sourceKind: varchar({ length: 40 }),
    sourceId: idRef(),
    createdBy: idRef(),
    voidedAt: at(),
    voidedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("project_costs_kind_check", oneOf(t.kind, PROJECT_COST_KINDS)),
    check("project_costs_status_check", oneOf(t.status, PROJECT_COST_STATUSES)),
    check("project_costs_amount_check", sql`${t.amount} > 0`),
    index("project_costs_project_idx").on(t.projectId, t.day),
    uniqueIndex("project_costs_source_key").on(t.sourceKind, t.sourceId).where(sql`${t.sourceKind} is not null`),
    check("project_costs_source_check", sql`(${t.sourceKind} is null) = (${t.sourceId} is null)`),
    foreignKey({ name: "project_costs_project_id_fkey", columns: [t.projectId], foreignColumns: [customerProjects._id] }),
  ],
);

export const deliveryVehicles = table(
  "delivery_vehicles",
  {
    _id: idPk(),
    /** The number plate, as written (`DHAKA METRO-TA 11-2233`); one per business, letters' case ignored. */
    registration: varchar({ length: 40 }).notNull(),
    name: varchar({ length: 120 }),
    /** What it carries at most, in kilograms (null: not said). */
    capacityKg: qty(),
    status: text().$type<DeliveryVehicleStatus>().notNull().default("active"),
    /** The driver it usually goes with (a staff member). */
    defaultDriverId: idRef(),
    note: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    check("delivery_vehicles_status_check", oneOf(t.status, DELIVERY_VEHICLE_STATUSES)),
    check("delivery_vehicles_capacity_check", sql`${t.capacityKg} is null or ${t.capacityKg} > 0`),
    uniqueIndex("delivery_vehicles_registration_key").on(sql`upper(${t.registration})`),
    foreignKey({ name: "delivery_vehicles_driver_id_fkey", columns: [t.defaultDriverId], foreignColumns: [staff.id] }),
  ],
);

export const deliveryVehicleAssignments = table(
  "delivery_vehicle_assignments",
  {
    _id: idPk(),
    deliveryId: idRef().notNull(),
    vehicleId: idRef().notNull(),
    driverId: idRef(),
    /** The load, in kilograms, when weighed or worked out (null: not known). */
    loadKg: qty(),
    status: text().$type<DeliveryAssignmentStatus>().notNull().default("assigned"),
    assignedBy: idRef(),
    releasedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("delivery_vehicle_assignments_status_check", oneOf(t.status, DELIVERY_ASSIGNMENT_STATUSES)),
    check("delivery_vehicle_assignments_load_check", sql`${t.loadKg} is null or ${t.loadKg} >= 0`),
    uniqueIndex("delivery_vehicle_assignments_delivery_key").on(t.deliveryId).where(sql`${t.status} = 'assigned'`),
    index("delivery_vehicle_assignments_vehicle_idx").on(t.vehicleId, t.createdAt.desc().nullsFirst()),
    foreignKey({ name: "delivery_vehicle_assignments_delivery_id_fkey", columns: [t.deliveryId], foreignColumns: [deliveries._id] }),
    foreignKey({ name: "delivery_vehicle_assignments_vehicle_id_fkey", columns: [t.vehicleId], foreignColumns: [deliveryVehicles._id] }),
    foreignKey({ name: "delivery_vehicle_assignments_driver_id_fkey", columns: [t.driverId], foreignColumns: [staff.id] }),
  ],
);

export const maxStockLevels = table(
  "max_stock_levels",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    variantId: idRef(),
    locationId: idRef().notNull(),
    maxQty: qty().notNull(),
    ...timestamps(),
  },
  (t) => [
    check("max_stock_levels_qty_check", sql`${t.maxQty} > 0`),
    unique("max_stock_levels_item_key").on(t.productId, t.variantId, t.locationId).nullsNotDistinct(),
    index("max_stock_levels_location_idx").on(t.locationId),
    foreignKey({ name: "max_stock_levels_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "max_stock_levels_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const overstockAlerts = table(
  "overstock_alerts",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    variantId: idRef(),
    locationId: idRef().notNull(),
    /** The business day it was raised on (once per item, branch and day). */
    day: date({ mode: "string" }).notNull(),
    onHand: qty().notNull(),
    maxQty: qty().notNull(),
    /** What took it above: `purchase_receipt` or `transfer_in`. */
    movementKind: varchar({ length: 40 }).notNull(),
    movementId: idRef(),
    status: text().$type<OverstockAlertStatus>().notNull().default("open"),
    seenAt: at(),
    seenBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("overstock_alerts_status_check", oneOf(t.status, OVERSTOCK_ALERT_STATUSES)),
    check("overstock_alerts_qty_check", sql`${t.onHand} > ${t.maxQty}`),
    unique("overstock_alerts_day_key").on(t.productId, t.variantId, t.locationId, t.day).nullsNotDistinct(),
    index("overstock_alerts_status_idx").on(t.status, t.day),
  ],
);
