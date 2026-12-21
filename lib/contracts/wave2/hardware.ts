import * as z from "zod";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, Money, MoneyIn, Quantity, QuantityIn, Rate, RateIn } from "./common";

/**
 * BT Wave 1 Lane H, Hardware (D-776; docs/business-types/08-hardware.md, 00-shared-foundations.md rows charges, project,
 * vehicle, max, weights). One API module (`hardware`), six areas:
 *
 * - `cutPieces.*` (`/api/v1/hardware/pieces*`, `/api/v1/hardware/cuts*`): the pieces of a length item and their cuts (saw
 *   loss, wastage, the remnant kept as a piece). The type-only feature `hardware.cut_pieces` (CONTRACT_FEATURES `cutPieces.`):
 *   a hardware shop's alone; another type's is 403 MODULE_DISABLED. The till sells pieces by naming them on a line
 *   (`pieceIds`, the sale route's loose line), a return brings the length back as a piece.
 * - `invoiceCharges.*` (`/api/v1/invoice-charges/*`): a document's typed charges (transport, loading, cutting, other). A
 *   till sale's are its custom lines naming `charge: { code }`; a quotation's or a sales order's are planned here. Settings →
 *   Inventory `invoiceCharges` (400 while off for a write).
 * - `weighSlips.*` (`/api/v1/weigh-slips*`): the printed weighment of a weighed sale line (D-768) against the quoted weight.
 * - `projects.*` (`/api/v1/projects*`): a customer's project, its linked documents, its own costs and its statement.
 *   Settings → Inventory `customerProjects`.
 * - `vehicles.*` (`/api/v1/delivery-vehicles*`): the delivery vehicle register and a delivery's vehicle and driver. Settings →
 *   Inventory `deliveryVehicles`.
 * - `maxStock.*` (`/api/v1/max-stock/:productId`, `/api/v1/overstock*`): an item's maximum per branch, the overstock list
 *   and the alerts a receipt or transfer raised. Settings → Inventory `maxStock`.
 *
 * Another branch's record is 404; another business's is never seen.
 */

const MEMBER = ["member"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const SEE_PIECES = ["inventory.view", "pos.access"] as const;
const CUT = ["inventory.adjust", "pos.access"] as const;
const SEE_DOCS = ["sales.view", "quotations.view", "sales_orders.view", "pos.access"] as const;
const PLAN_CHARGES = ["quotations.create", "sales_orders.manage"] as const;
const SEE_SLIPS = ["pos.access", "sales.view"] as const;
const ISSUE_SLIPS = ["pos.access", "sales.create"] as const;
const SEE_VEHICLES = ["sales_orders.view", "inventory.view"] as const;
const QueryFlag = z.enum(["true", "false"]).transform((value) => value === "true");
const Limit = z.coerce.number().int().min(1).max(500).optional();

export const STOCK_PIECE_STATUSES = ["in_stock", "cut", "sold", "scrapped", "void"] as const;
export const STOCK_PIECE_SOURCES = ["registered", "cut", "remnant", "return"] as const;
export const INVOICE_CHARGE_CODES = ["transport", "loading", "cutting", "other"] as const;
export const INVOICE_CHARGE_DOC_KINDS = ["sale", "quotation", "sales_order"] as const;
export const PROJECT_STATUSES = ["open", "completed", "closed", "cancelled"] as const;
export const PROJECT_DOC_KINDS = ["quotation", "sales_order", "delivery", "sale", "payment"] as const;
export const PROJECT_COST_KINDS = ["material", "labour", "transport", "equipment", "other"] as const;
export const DELIVERY_VEHICLE_STATUSES = ["active", "maintenance", "retired"] as const;

// ---------------------------------------------------------------- cut pieces

const PieceSchema = z.object({
  id: IdSchema,
  code: z.string(),
  productId: IdSchema,
  productName: z.string(),
  variantId: IdSchema.nullable(),
  variantName: z.string().nullable(),
  locationId: IdSchema,
  locationName: z.string(),
  length: Quantity,
  unitSymbol: z.string(),
  status: z.enum(STOCK_PIECE_STATUSES),
  source: z.enum(STOCK_PIECE_SOURCES),
  parentPieceId: IdSchema.nullable(),
  cutJobId: IdSchema.nullable().describe("The cut that made it."),
  saleId: IdSchema.nullable(),
  bin: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: InstantSchema,
});
const PiecesSchema = z.object({ pieces: z.array(PieceSchema) });

const CutPlanSchema = z.object({
  startLength: Quantity,
  cuts: z.array(Quantity),
  cutTotal: Quantity,
  sawLoss: Quantity,
  wastage: Quantity,
  remnant: Quantity,
  keepsRemnant: z.boolean(),
});

const CutJobSchema = CutPlanSchema.omit({ keepsRemnant: true }).extend({
  id: IdSchema,
  number: z.string(),
  status: z.enum(["done", "reversed"]),
  pieceId: IdSchema,
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  locationId: IdSchema,
  remnantPieceId: IdSchema.nullable(),
  cuttingFee: Money,
  saleId: IdSchema.nullable(),
  note: z.string().nullable(),
  pieces: z.array(PieceSchema).describe("The pieces it made: the cuts, then the remnant."),
  createdAt: InstantSchema,
  reversedAt: InstantSchema.nullable(),
  reverseReason: z.string().nullable(),
});

const CutBody = z.object({
  pieceId: IdSchema,
  cuts: z.array(QuantityIn).min(1).max(50).describe("The lengths to cut, in order, in the item's unit."),
  kerf: QuantityIn.nullable().optional().describe("Saw loss per cut (the blade's width)."),
  wastage: QuantityIn.nullable().optional().describe("An offcut thrown away besides the cuts."),
  minRemnant: QuantityIn.nullable().optional().describe("A remnant shorter than this is wastage (default 0.1)."),
  cuttingFee: MoneyIn.nullable().optional().describe("The fee for the cutting; the till adds it to the sale as a `cutting` charge."),
  saleId: IdSchema.nullable().optional().describe("A cut for a sale already made: its pieces are that sale's (the sale's line of the item)."),
  note: z.string().max(500).nullable().optional(),
  requestKey: z.string().max(100).nullable().optional(),
});

export const piecesFindContract = defineRoute({
  id: "cutPieces.pieces.find",
  method: "GET",
  path: "/api/v1/hardware/pieces",
  auth: MEMBER,
  permission: SEE_PIECES,
  rateLimit: { action: "hardware:read", preset: "browse" },
  tags: ["hardware"],
  querystring: z.object({
    productId: IdSchema.optional(),
    variantId: IdSchema.optional(),
    locationId: IdSchema.optional(),
    minLength: QuantityIn.optional().describe("Pieces at least this long, the shortest first (remnants before full lengths)."),
    status: z.enum([...STOCK_PIECE_STATUSES, "any"]).optional(),
    remnantsOnly: QueryFlag.optional(),
    limit: Limit,
  }),
  summary: "Find pieces of length stock",
  response: PiecesSchema,
});

export const pieceGetContract = defineRoute({
  id: "cutPieces.pieces.get",
  method: "GET",
  path: "/api/v1/hardware/pieces/:piece",
  auth: MEMBER,
  permission: SEE_PIECES,
  rateLimit: { action: "hardware:read", preset: "browse" },
  tags: ["hardware"],
  params: z.object({ piece: z.string().min(1).max(40).describe("The piece's id or its code (`PC-000031`).") }),
  summary: "A piece by its id or code",
  response: PieceSchema,
});

export const piecesRegisterContract = defineRoute({
  id: "cutPieces.pieces.register",
  method: "POST",
  path: "/api/v1/hardware/pieces",
  auth: MEMBER,
  permission: "inventory.adjust",
  rateLimit: { action: "hardware:write", preset: "moderate" },
  tags: ["hardware"],
  body: z.object({
    productId: IdSchema,
    variantId: IdSchema.nullable().optional(),
    locationId: IdSchema,
    lengths: z.array(QuantityIn).min(1).max(200),
    bin: z.string().max(40).nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  }),
  summary: "Register pieces against the length on hand",
  description: "No stock moves. 400 when the pieces in stock would add up to more than the branch's on-hand of the item.",
  response: PiecesSchema,
});

export const pieceScrapContract = defineRoute({
  id: "cutPieces.pieces.scrap",
  method: "POST",
  path: "/api/v1/hardware/pieces/:pieceId/scrap",
  auth: MEMBER,
  permission: "inventory.adjust",
  rateLimit: { action: "hardware:write", preset: "moderate" },
  tags: ["hardware"],
  params: z.object({ pieceId: IdSchema }),
  body: z.object({ note: z.string().max(500).nullable().optional() }),
  summary: "Scrap a piece in stock",
  response: PieceSchema,
});

export const cutPreviewContract = defineRoute({
  id: "cutPieces.cuts.preview",
  method: "POST",
  path: "/api/v1/hardware/cuts/preview",
  auth: MEMBER,
  permission: SEE_PIECES,
  rateLimit: { action: "hardware:read", preset: "browse" },
  tags: ["hardware"],
  body: CutBody,
  summary: "The plan of a cut, without cutting",
  response: CutPlanSchema,
});

export const cutCreateContract = defineRoute({
  id: "cutPieces.cuts.create",
  method: "POST",
  path: "/api/v1/hardware/cuts",
  auth: MEMBER,
  permission: CUT,
  rateLimit: { action: "hardware:write", preset: "moderate" },
  tags: ["hardware"],
  body: CutBody,
  summary: "Cut a piece",
  description: "The piece becomes `cut`; its cuts and the remnant are new pieces; the saw loss and wastage leave stock (an adjustment). 409 when the piece is not in stock. A retry with the same `requestKey` answers the first cut.",
  response: CutJobSchema,
});

export const cutsFindContract = defineRoute({
  id: "cutPieces.cuts.find",
  method: "GET",
  path: "/api/v1/hardware/cuts",
  auth: MEMBER,
  permission: SEE_PIECES,
  rateLimit: { action: "hardware:read", preset: "browse" },
  tags: ["hardware"],
  querystring: z.object({ productId: IdSchema.optional(), pieceId: IdSchema.optional(), saleId: IdSchema.optional(), limit: Limit }),
  summary: "Cuts made, latest first",
  response: z.object({ cuts: z.array(CutJobSchema) }),
});

export const cutGetContract = defineRoute({
  id: "cutPieces.cuts.get",
  method: "GET",
  path: "/api/v1/hardware/cuts/:cutId",
  auth: MEMBER,
  permission: SEE_PIECES,
  rateLimit: { action: "hardware:read", preset: "browse" },
  tags: ["hardware"],
  params: z.object({ cutId: IdSchema }),
  summary: "A cut",
  response: CutJobSchema,
});

export const cutReverseContract = defineRoute({
  id: "cutPieces.cuts.reverse",
  method: "POST",
  path: "/api/v1/hardware/cuts/:cutId/reverse",
  auth: MEMBER,
  permission: "inventory.adjust",
  rateLimit: { action: "hardware:write", preset: "moderate" },
  tags: ["hardware"],
  params: z.object({ cutId: IdSchema }),
  body: z.object({ reason: z.string().max(500).nullable().optional() }),
  summary: "Undo a cut",
  description: "Only while every piece it made is still in stock: they are voided, the piece is back, the saw loss and wastage come back. 409 otherwise (a sold cut is reversed by its sale's return).",
  response: CutJobSchema,
});

// ---------------------------------------------------------------- invoice charges

const ChargeSchema = z.object({
  id: IdSchema,
  docKind: z.enum(INVOICE_CHARGE_DOC_KINDS),
  docId: IdSchema,
  saleLineId: IdSchema.nullable(),
  code: z.enum(INVOICE_CHARGE_CODES),
  label: z.string(),
  amount: Money.describe("Before tax."),
  taxRate: Rate.nullable(),
  tax: Money,
  total: Money,
  cutJobId: IdSchema.nullable(),
  state: z.enum(["active", "void", "reversed", "partly_reversed"]).describe("A sale's charge: reversed by its line's return or the sale's void."),
  reversedTotal: Money,
  note: z.string().nullable(),
  createdAt: InstantSchema,
});
const ChargesSchema = z.object({ charges: z.array(ChargeSchema) });

export const chargesOfDocContract = defineRoute({
  id: "invoiceCharges.doc",
  method: "GET",
  path: "/api/v1/invoice-charges/doc/:docKind/:docId",
  auth: MEMBER,
  permission: SEE_DOCS,
  rateLimit: { action: "invoiceCharges:read", preset: "browse" },
  tags: ["invoice-charges"],
  params: z.object({ docKind: z.enum(INVOICE_CHARGE_DOC_KINDS), docId: IdSchema }),
  summary: "A document's typed charges",
  response: ChargesSchema.extend({ enabled: z.boolean().describe("Settings → Inventory `invoiceCharges` is on (a page offers adding one).") }),
});

export const chargeAddContract = defineRoute({
  id: "invoiceCharges.add",
  method: "POST",
  path: "/api/v1/invoice-charges",
  auth: MEMBER,
  permission: PLAN_CHARGES,
  rateLimit: { action: "invoiceCharges:write", preset: "moderate" },
  tags: ["invoice-charges"],
  body: z.object({
    docKind: z.enum(["quotation", "sales_order"]),
    docId: IdSchema,
    code: z.enum(INVOICE_CHARGE_CODES),
    amount: MoneyIn,
    taxRate: RateIn.nullable().optional(),
    label: z.string().max(200).nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  }),
  summary: "Plan a charge on a quotation or a sales order",
  description: "400 while Settings → Inventory `invoiceCharges` is off; 409 when the document is no longer open. A till sale's charge is its own custom line naming `charge: { code }`.",
  response: ChargesSchema,
});

export const chargeVoidContract = defineRoute({
  id: "invoiceCharges.void",
  method: "POST",
  path: "/api/v1/invoice-charges/charges/:chargeId/void",
  auth: MEMBER,
  permission: PLAN_CHARGES,
  rateLimit: { action: "invoiceCharges:write", preset: "moderate" },
  tags: ["invoice-charges"],
  params: z.object({ chargeId: IdSchema }),
  summary: "Void a planned charge",
  description: "409 for a sale's charge: it is reversed by returning its line.",
  response: ChargesSchema,
});

export const chargeSummaryContract = defineRoute({
  id: "invoiceCharges.summary",
  method: "GET",
  path: "/api/v1/invoice-charges/summary",
  auth: MEMBER,
  permission: "sales.view",
  rateLimit: { action: "invoiceCharges:read", preset: "browse" },
  tags: ["invoice-charges"],
  querystring: z.object({ fromDay: Day, toDay: Day }),
  summary: "The sales' charges by code over business days, net of returns and voids",
  response: z.object({
    rows: z.array(z.object({ code: z.enum(INVOICE_CHARGE_CODES), count: z.number().int(), amount: Money, tax: Money, total: Money, reversedTotal: Money, net: Money })),
  }),
});

// ---------------------------------------------------------------- weigh slips

const WeighSlipSchema = z.object({
  id: IdSchema,
  number: z.string(),
  saleId: IdSchema,
  saleNumber: z.string(),
  saleLineId: IdSchema,
  customerName: z.string().nullable(),
  productId: IdSchema.nullable(),
  itemName: z.string(),
  unitSymbol: z.string(),
  grossQty: Quantity,
  tareQty: Quantity,
  netQty: Quantity,
  quotedQty: Quantity.nullable(),
  qtyDifference: Quantity.nullable().describe("Net − quoted."),
  unitPrice: Money,
  quotedAmount: Money.nullable(),
  actualAmount: Money,
  amountDifference: Money.nullable().describe("What the actual weight changed in the price."),
  vehicleId: IdSchema.nullable(),
  vehicleNumber: z.string().nullable(),
  deliveryId: IdSchema.nullable(),
  note: z.string().nullable(),
  status: z.enum(["active", "void"]),
  printCount: z.number().int(),
  lastPrintedAt: InstantSchema.nullable(),
  issuedAt: InstantSchema,
});

export const weighSlipsOfSaleContract = defineRoute({
  id: "weighSlips.forSale",
  method: "GET",
  path: "/api/v1/weigh-slips",
  auth: MEMBER,
  permission: SEE_SLIPS,
  rateLimit: { action: "weighSlips:read", preset: "browse" },
  tags: ["weigh-slips"],
  querystring: z.object({ saleId: IdSchema.optional(), saleNumber: z.string().max(40).optional() }),
  summary: "A sale (by id or number) and its weighed lines, each with its slip once issued",
  response: z.object({
    sale: z.object({ id: IdSchema, number: z.string(), customerName: z.string().nullable(), soldAt: InstantSchema, status: z.string() }),
    lines: z.array(
      z.object({
        saleLineId: IdSchema,
        itemName: z.string(),
        unitSymbol: z.string(),
        grossQty: Quantity,
        tareQty: Quantity,
        netQty: Quantity,
        unitPrice: Money,
        amount: Money,
        slip: WeighSlipSchema.nullable(),
      }),
    ),
  }),
});

export const weighSlipGetContract = defineRoute({
  id: "weighSlips.get",
  method: "GET",
  path: "/api/v1/weigh-slips/:slipId",
  auth: MEMBER,
  permission: SEE_SLIPS,
  rateLimit: { action: "weighSlips:read", preset: "browse" },
  tags: ["weigh-slips"],
  params: z.object({ slipId: IdSchema }),
  summary: "A weigh slip",
  response: WeighSlipSchema,
});

export const weighSlipIssueContract = defineRoute({
  id: "weighSlips.issue",
  method: "POST",
  path: "/api/v1/weigh-slips",
  auth: MEMBER,
  permission: ISSUE_SLIPS,
  rateLimit: { action: "weighSlips:write", preset: "moderate" },
  tags: ["weigh-slips"],
  body: z.object({
    saleId: IdSchema,
    saleLineId: IdSchema,
    quotedQty: QuantityIn.nullable().optional().describe("The weight the customer was quoted."),
    vehicleId: IdSchema.nullable().optional(),
    deliveryId: IdSchema.nullable().optional(),
    note: z.string().max(500).nullable().optional(),
  }),
  summary: "Issue a weighed line's slip once",
  description: "400 for a line that was not weighed (no gross and tare, D-768). A second issue answers the first.",
  response: WeighSlipSchema,
});

export const weighSlipPrintedContract = defineRoute({
  id: "weighSlips.printed",
  method: "POST",
  path: "/api/v1/weigh-slips/:slipId/printed",
  auth: MEMBER,
  permission: SEE_SLIPS,
  rateLimit: { action: "weighSlips:write", preset: "moderate" },
  tags: ["weigh-slips"],
  params: z.object({ slipId: IdSchema }),
  summary: "Count a print of a weigh slip",
  response: WeighSlipSchema,
});

// ---------------------------------------------------------------- projects

const ProjectSchema = z.object({
  id: IdSchema,
  number: z.string(),
  customerId: IdSchema,
  customerName: z.string(),
  tradeType: z.string().nullable().describe("BT HP2 (D-750): the customer's trade type key (`contractor`, `builder`, `engineer`…); null: none."),
  tradeTypeLabel: z.string().nullable(),
  name: z.string(),
  siteAddress: z.string().nullable(),
  status: z.enum(PROJECT_STATUSES),
  budget: Money.nullable(),
  startOn: Day.nullable(),
  endOn: Day.nullable(),
  costCentreId: IdSchema.nullable(),
  costCentreName: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: InstantSchema,
});

const ProjectStatementSchema = z.object({
  project: ProjectSchema,
  documents: z.array(
    z.object({
      kind: z.enum(PROJECT_DOC_KINDS),
      id: IdSchema,
      number: z.string(),
      status: z.string(),
      total: Money,
      due: Money.nullable(),
      at: InstantSchema.describe("When it was made."),
      viaOrder: z.boolean().describe("Brought in by a linked sales order, not linked itself."),
    }),
  ),
  costs: z.array(z.object({ id: IdSchema, kind: z.enum(PROJECT_COST_KINDS), day: Day, description: z.string(), amount: Money, status: z.enum(["active", "void"]) })),
  figures: z.object({
    budget: Money.nullable(),
    quoted: Money,
    ordered: Money,
    invoiced: Money,
    returned: Money,
    paidOnSales: Money,
    receipts: Money,
    outstanding: Money,
    revenue: Money,
    goodsCost: Money,
    linesWithoutCost: z.number().int(),
    otherCosts: Money,
    cost: Money,
    profit: Money,
    margin: z.number().nullable().describe("Profit over revenue, in percent."),
    budgetLeft: Money.nullable(),
  }),
});

const ProjectBody = z.object({
  customerId: IdSchema.optional(),
  name: z.string().min(1).max(200),
  siteAddress: z.string().max(500).nullable().optional(),
  budget: MoneyIn.nullable().optional(),
  startOn: Day.nullable().optional(),
  endOn: Day.nullable().optional(),
  costCentreId: IdSchema.nullable().optional(),
  note: z.string().max(1000).nullable().optional(),
  status: z.enum(PROJECT_STATUSES).optional(),
});
const ProjectParams = z.object({ projectId: IdSchema });

export const projectsFindContract = defineRoute({
  id: "projects.find",
  method: "GET",
  path: "/api/v1/projects",
  auth: MEMBER,
  permission: "customers.view",
  rateLimit: { action: "projects:read", preset: "browse" },
  tags: ["projects"],
  querystring: z.object({ customerId: IdSchema.optional(), status: z.enum([...PROJECT_STATUSES, "any"]).optional(), q: z.string().max(100).optional(), tradeType: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).optional().describe("BT HP2 (D-750): only the projects of this trade's customers."), limit: Limit }),
  summary: "Customer projects, latest first",
  response: z.object({ projects: z.array(ProjectSchema) }),
});

export const projectCreateContract = defineRoute({
  id: "projects.create",
  method: "POST",
  path: "/api/v1/projects",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: { action: "projects:write", preset: "moderate" },
  tags: ["projects"],
  body: ProjectBody.extend({ customerId: IdSchema }),
  summary: "Start a customer project",
  description: "400 while Settings → Inventory `customerProjects` is off.",
  response: ProjectSchema,
});

export const projectGetContract = defineRoute({
  id: "projects.get",
  method: "GET",
  path: "/api/v1/projects/:projectId",
  auth: MEMBER,
  permission: "customers.view",
  rateLimit: { action: "projects:read", preset: "browse" },
  tags: ["projects"],
  params: ProjectParams,
  summary: "A project's statement: documents, costs, outstanding and profit",
  response: ProjectStatementSchema,
});

export const projectUpdateContract = defineRoute({
  id: "projects.update",
  method: "PUT",
  path: "/api/v1/projects/:projectId",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: { action: "projects:write", preset: "moderate" },
  tags: ["projects"],
  params: ProjectParams,
  body: ProjectBody,
  summary: "Edit a project (its customer stays)",
  response: ProjectSchema,
});

export const projectLinkContract = defineRoute({
  id: "projects.link",
  method: "POST",
  path: "/api/v1/projects/:projectId/links",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: { action: "projects:write", preset: "moderate" },
  tags: ["projects"],
  params: ProjectParams,
  body: z.object({ docKind: z.enum(PROJECT_DOC_KINDS), docId: IdSchema.optional(), docNumber: z.string().min(1).max(40).optional().describe("The document's number instead of its id (`INV-0012`).") }),
  summary: "Link a document of the project's customer to the project",
  description: "A document is in one project at a time: linking it here moves it. 400 for another customer's document.",
  response: ProjectStatementSchema,
});

export const projectCostAddContract = defineRoute({
  id: "projects.costs.add",
  method: "POST",
  path: "/api/v1/projects/:projectId/costs",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: { action: "projects:write", preset: "moderate" },
  tags: ["projects"],
  params: ProjectParams,
  body: z.object({ kind: z.enum(PROJECT_COST_KINDS).optional(), day: Day, description: z.string().min(1).max(300), amount: MoneyIn }),
  summary: "Add a cost to a project",
  response: ProjectStatementSchema,
});

export const projectCostVoidContract = defineRoute({
  id: "projects.costs.void",
  method: "POST",
  path: "/api/v1/projects/:projectId/costs/:costId/void",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: { action: "projects:write", preset: "moderate" },
  tags: ["projects"],
  params: z.object({ projectId: IdSchema, costId: IdSchema }),
  summary: "Void a project's cost",
  response: ProjectStatementSchema,
});

export const projectOfDocumentContract = defineRoute({
  id: "projects.ofDocument",
  method: "GET",
  path: "/api/v1/projects/of/:docKind/:docId",
  auth: MEMBER,
  permission: SEE_DOCS,
  rateLimit: { action: "projects:read", preset: "browse" },
  tags: ["projects"],
  params: z.object({ docKind: z.enum(PROJECT_DOC_KINDS), docId: IdSchema }),
  summary: "The project a document is linked to",
  response: z.object({ project: ProjectSchema.nullable() }),
});

// ---------------------------------------------------------------- delivery vehicles

const VehicleSchema = z.object({
  id: IdSchema,
  registration: z.string(),
  name: z.string().nullable(),
  capacityKg: Quantity.nullable(),
  status: z.enum(DELIVERY_VEHICLE_STATUSES),
  defaultDriverId: IdSchema.nullable(),
  defaultDriverName: z.string().nullable(),
  note: z.string().nullable(),
  openDeliveries: z.number().int(),
});
const AssignmentSchema = z.object({
  id: IdSchema,
  deliveryId: IdSchema,
  deliveryNumber: z.string(),
  deliveryStatus: z.string(),
  orderNumber: z.string(),
  vehicleId: IdSchema,
  registration: z.string(),
  driverId: IdSchema.nullable(),
  driverName: z.string().nullable(),
  loadKg: Quantity.nullable(),
  status: z.enum(["assigned", "released"]),
  assignedAt: InstantSchema,
});
const VehicleBody = z.object({
  registration: z.string().min(1).max(40),
  name: z.string().max(120).nullable().optional(),
  capacityKg: QuantityIn.nullable().optional(),
  status: z.enum(DELIVERY_VEHICLE_STATUSES).optional(),
  defaultDriverId: IdSchema.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

export const vehiclesFindContract = defineRoute({
  id: "vehicles.find",
  method: "GET",
  path: "/api/v1/delivery-vehicles",
  auth: MEMBER,
  permission: SEE_VEHICLES,
  rateLimit: { action: "vehicles:read", preset: "browse" },
  tags: ["delivery-vehicles"],
  querystring: z.object({ status: z.enum([...DELIVERY_VEHICLE_STATUSES, "any"]).optional() }),
  summary: "The delivery vehicles",
  response: z.object({ vehicles: z.array(VehicleSchema) }),
});

export const vehicleCreateContract = defineRoute({
  id: "vehicles.create",
  method: "POST",
  path: "/api/v1/delivery-vehicles",
  auth: MEMBER,
  permission: "sales_orders.manage",
  rateLimit: { action: "vehicles:write", preset: "moderate" },
  tags: ["delivery-vehicles"],
  body: VehicleBody,
  summary: "Add a delivery vehicle",
  description: "400 while Settings → Inventory `deliveryVehicles` is off, or for a registration already used.",
  response: VehicleSchema,
});

export const vehicleUpdateContract = defineRoute({
  id: "vehicles.update",
  method: "PUT",
  path: "/api/v1/delivery-vehicles/:vehicleId",
  auth: MEMBER,
  permission: "sales_orders.manage",
  rateLimit: { action: "vehicles:write", preset: "moderate" },
  tags: ["delivery-vehicles"],
  params: z.object({ vehicleId: IdSchema }),
  body: VehicleBody,
  summary: "Edit a delivery vehicle (retire it, never delete it)",
  response: VehicleSchema,
});

export const vehicleTripsContract = defineRoute({
  id: "vehicles.trips",
  method: "GET",
  path: "/api/v1/delivery-vehicles/:vehicleId/trips",
  auth: MEMBER,
  permission: SEE_VEHICLES,
  rateLimit: { action: "vehicles:read", preset: "browse" },
  tags: ["delivery-vehicles"],
  params: z.object({ vehicleId: IdSchema }),
  summary: "A vehicle and its trips, latest first",
  response: z.object({ vehicle: VehicleSchema, trips: z.array(AssignmentSchema) }),
});

export const vehicleAssignContract = defineRoute({
  id: "vehicles.assign",
  method: "POST",
  path: "/api/v1/delivery-vehicles/assignments",
  auth: MEMBER,
  permission: "sales_orders.deliver",
  rateLimit: { action: "vehicles:write", preset: "moderate" },
  tags: ["delivery-vehicles"],
  body: z.object({ deliveryId: IdSchema, vehicleId: IdSchema, driverId: IdSchema.nullable().optional(), loadKg: QuantityIn.nullable().optional() }),
  summary: "Give a delivery its vehicle and driver",
  description: "The vehicle's usual driver when none is named; the driver is also the delivery's. A load above the vehicle's capacity is 400; a delivered or cancelled delivery 409.",
  response: AssignmentSchema,
});

export const vehicleOfDeliveryContract = defineRoute({
  id: "vehicles.forDelivery",
  method: "GET",
  path: "/api/v1/delivery-vehicles/deliveries/:deliveryId",
  auth: MEMBER,
  permission: SEE_VEHICLES,
  rateLimit: { action: "vehicles:read", preset: "browse" },
  tags: ["delivery-vehicles"],
  params: z.object({ deliveryId: IdSchema }),
  summary: "A delivery's vehicle now",
  response: z.object({ assignment: AssignmentSchema.nullable() }),
});

export const vehicleReleaseContract = defineRoute({
  id: "vehicles.release",
  method: "POST",
  path: "/api/v1/delivery-vehicles/deliveries/:deliveryId/release",
  auth: MEMBER,
  permission: "sales_orders.deliver",
  rateLimit: { action: "vehicles:write", preset: "moderate" },
  tags: ["delivery-vehicles"],
  params: z.object({ deliveryId: IdSchema }),
  summary: "Take the vehicle off a delivery not yet delivered",
  response: z.object({ assignment: AssignmentSchema.nullable() }),
});

// ---------------------------------------------------------------- maximum stock

const MaxLevelSchema = z.object({
  locationId: IdSchema,
  locationName: z.string(),
  variantId: IdSchema.nullable(),
  maxQty: Quantity.nullable(),
  onHand: Quantity,
  reorderLevel: Quantity.nullable(),
  excess: Quantity,
});
const OverstockAlertSchema = z.object({
  id: IdSchema,
  productId: IdSchema,
  productName: z.string(),
  variantId: IdSchema.nullable(),
  locationId: IdSchema,
  locationName: z.string(),
  day: Day,
  onHand: Quantity,
  maxQty: Quantity,
  movementKind: z.string(),
  status: z.enum(["open", "seen"]),
});

export const maxStockGetContract = defineRoute({
  id: "maxStock.get",
  method: "GET",
  path: "/api/v1/max-stock/:productId",
  auth: MEMBER,
  permission: ["products.view", "inventory.view"] as const,
  rateLimit: { action: "maxStock:read", preset: "browse" },
  tags: ["max-stock"],
  params: z.object({ productId: IdSchema }),
  querystring: z.object({ variantId: IdSchema.optional() }),
  summary: "An item's maximum at each branch, with its on-hand",
  response: z.object({ levels: z.array(MaxLevelSchema) }),
});

export const maxStockSaveContract = defineRoute({
  id: "maxStock.save",
  method: "PUT",
  path: "/api/v1/max-stock/:productId",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: { action: "maxStock:write", preset: "moderate" },
  tags: ["max-stock"],
  params: z.object({ productId: IdSchema }),
  body: z.object({
    variantId: IdSchema.nullable().optional(),
    levels: z.array(z.object({ locationId: IdSchema, maxQty: QuantityIn.nullable().describe("Null clears the branch's maximum.") })).max(200),
  }),
  summary: "Save an item's maxima, branch by branch",
  description: "400 while Settings → Inventory `maxStock` is off.",
  response: z.object({ levels: z.array(MaxLevelSchema) }),
});

export const overstockFindContract = defineRoute({
  id: "maxStock.overstock",
  method: "GET",
  path: "/api/v1/overstock",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: { action: "maxStock:read", preset: "browse" },
  tags: ["max-stock"],
  querystring: z.object({ locationId: IdSchema.optional(), limit: Limit }),
  summary: "Every level above its maximum now, the largest excess first",
  response: z.object({
    rows: z.array(
      z.object({
        productId: IdSchema,
        productName: z.string(),
        variantId: IdSchema.nullable(),
        variantName: z.string().nullable(),
        locationId: IdSchema,
        locationName: z.string(),
        onHand: Quantity,
        maxQty: Quantity,
        excess: Quantity,
      }),
    ),
  }),
});

export const overstockAlertsContract = defineRoute({
  id: "maxStock.alerts",
  method: "GET",
  path: "/api/v1/overstock/alerts",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: { action: "maxStock:read", preset: "browse" },
  tags: ["max-stock"],
  querystring: z.object({ status: z.enum(["open", "seen", "any"]).optional(), limit: Limit }),
  summary: "The overstock alerts receipts and transfers raised",
  response: z.object({ alerts: z.array(OverstockAlertSchema) }),
});

export const overstockAlertSeenContract = defineRoute({
  id: "maxStock.alerts.seen",
  method: "POST",
  path: "/api/v1/overstock/alerts/:alertId/seen",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: { action: "maxStock:write", preset: "moderate" },
  tags: ["max-stock"],
  params: z.object({ alertId: IdSchema }),
  summary: "Mark an overstock alert seen",
  response: z.object({ alerts: z.array(OverstockAlertSchema) }),
});

export const HARDWARE_CONTRACTS = [
  piecesFindContract,
  pieceGetContract,
  piecesRegisterContract,
  pieceScrapContract,
  cutPreviewContract,
  cutCreateContract,
  cutsFindContract,
  cutGetContract,
  cutReverseContract,
  chargesOfDocContract,
  chargeAddContract,
  chargeVoidContract,
  chargeSummaryContract,
  weighSlipsOfSaleContract,
  weighSlipGetContract,
  weighSlipIssueContract,
  weighSlipPrintedContract,
  projectsFindContract,
  projectCreateContract,
  projectGetContract,
  projectUpdateContract,
  projectLinkContract,
  projectCostAddContract,
  projectCostVoidContract,
  projectOfDocumentContract,
  vehiclesFindContract,
  vehicleCreateContract,
  vehicleUpdateContract,
  vehicleTripsContract,
  vehicleAssignContract,
  vehicleOfDeliveryContract,
  vehicleReleaseContract,
  maxStockGetContract,
  maxStockSaveContract,
  overstockFindContract,
  overstockAlertsContract,
  overstockAlertSeenContract,
] as const;
