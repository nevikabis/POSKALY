import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "@/lib/contracts/wave2/route";
import { Cost, decimalIn, IdSchema, InstantSchema, listPage, listQuery, Money, Rate } from "./common";

/**
 * CG3 W3-T7 (G9.1 to G9.3; design/IN-DG.md DG1 to DG7, F9, F10): digital goods, the `digital` API module
 * (packages/core/src/digital/*).
 *
 * Staff routes need `digital.manage` (setup, pools, the log); Resend needs `digital.fulfil`. The plan feature `digital_goods`
 * gates every one (the join maps the route ids in `features.ts`). Two public routes under `/api/v1/public/downloads/:token`
 * serve the customer's link (DG6): `anonymous` or a signed-in portal `customer`, the business named by `X-Tenant-Handle`.
 * Opening the page counts nothing; `download` counts one and answers a short-lived signed URL. The product's file is uploaded by
 * the one route the module registers by hand, `PUT /api/v1/digital/products/:productId/file` (raw body, 25 MB at most).
 *
 * A code is never returned by any staff route: lists carry `mask` only. Money travels as decimal strings, instants in UTC.
 * Refusals are `409 CONFLICT` with `details.digitalRefusal`: `pool_name_taken`, `not_digital`, `no_provider`, `revoked`,
 * and, on the public routes, `expired`, `used_up`, `refunded`, `unsigned`.
 *
 * BT T2 Digital Goods (D-772): hold for review. `digital.review.*` (the rule) is the type-only feature `digital.review` (a
 * digital goods shop's); the queue, approve and reject (`digital.fulfilments.held|approve|reject`, `digital.approve`) ride on
 * `digital.goods`. Resend answers 409 `held` or `rejected`; approve and reject 409 `not_held`; the public routes `held`, `declined`.
 *
 * BT T3 Digital Goods (D-773): a digital goods shop's item also carries `dailyLimit` (units per customer per business day),
 * `region` and `regionNote` (another type's save that sends them is 400); `digital.review.blocks*` (`digital.approve`, on
 * `digital.review`) block a customer from digital items and lift it (409 `already_blocked`, `not_blocked`). A sale over a
 * limit or for a blocked customer is 400 (`lines`, `customerId`); an offline one is held (`daily_limit`, `blocked`).
 *
 * BT T4 Digital Goods (D-762): an import takes the batch's `supplierId`, `currency`, `unitCost` (and `exchangeRate` for a
 * currency not the business's); a code's cost reaches its sale line and the sale journal; `digital.margin.report` (on
 * `digital.goods`, `digital.manage`). BT T5 (D-762): `digital.review.replace`, `digital.review.replacements` and
 * `digital.review.claims*` need `digital.claims` and the type-only feature `digital.review`.
 */

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, permission: "digital.manage", rateLimit: { action: "digital:read", preset: "browse" }, tags: ["digital"] } as const;
const WRITE = { auth: MEMBER, permission: "digital.manage", rateLimit: { action: "digital:write", preset: "moderate" }, idempotency: "optional", tags: ["digital"] } as const;
const FULFIL = { auth: MEMBER, permission: "digital.fulfil", rateLimit: { action: "digital:fulfil", preset: "moderate" }, idempotency: "optional", tags: ["digital"] } as const;
const PUBLIC = {
  auth: ["customer", "anonymous"] as const,
  exposure: "public" as const,
  tags: ["digital", "download-page"] as const,
  headers: [{ name: "x-tenant-handle", required: true, description: "The business's handle (the download page's address)." }],
};
const IdParams = z.object({ id: IdSchema });
const ProductParams = z.object({ productId: IdSchema });
const Token = z.string().regex(/^d[A-Za-z0-9_-]{24}$/, "Not a download link");

const DeliveryKind = z.enum(["code", "file", "provider", "credit"]);
const CreditUnit = z.enum(["minutes", "sessions", "birr"]);
const CodeStatus = z.enum(["available", "held", "sold", "revoked", "void", "defective"]);
const Version = z.number().int().min(1).nullable().optional().describe("The `version` read: a write since answers 412.");

const ChannelsSchema = z.object({ receipt: z.boolean(), sms: z.boolean(), email: z.boolean(), portal: z.boolean() });
/** BT T3 (D-773): `DIGITAL_REGIONS` (packages/db/src/vocab/digital/regions.ts), held equal by core's test. */
export const DIGITAL_REGION_VALUES = ["global", "asia", "south_asia", "east_asia", "middle_east", "europe", "uk", "usa", "north_america", "latin_america", "africa", "oceania"] as const;
const Region = z.enum(DIGITAL_REGION_VALUES);

export const DigitalItemSchema = component(
  "DigitalItem",
  z.object({
    productId: IdSchema,
    name: z.string(),
    sku: z.string().nullable(),
    price: Money,
    imageUrl: z.string().nullable(),
    isDigitalKind: z.boolean().describe("False: the product's kind is not Digital (DG2 shows the notice)."),
    delivery: DeliveryKind.nullable().describe("Null: not set up."),
    ready: z.boolean(),
    poolId: IdSchema.nullable(),
    poolName: z.string().nullable(),
    poolAvailable: z.number().int().nullable(),
    lowAlertAt: z.number().int().nullable(),
    printOnReceipt: z.boolean(),
    instructions: z.string().nullable(),
    file: z.object({ name: z.string(), size: z.number().int(), contentType: z.string().nullable() }).nullable(),
    linkHours: z.number().int(),
    maxDownloads: z.number().int(),
    provider: z.object({ url: z.string(), undoOnRefund: z.boolean(), hasSecret: z.boolean(), lastTestAt: InstantSchema.nullable(), lastTestOk: z.boolean().nullable(), lastTestResponse: z.string().nullable() }).nullable(),
    credit: z.object({ amount: Money, unit: CreditUnit, expiresDays: z.number().int().nullable() }).nullable(),
    channels: ChannelsSchema,
    dailyLimit: z.number().int().nullable().describe("BT T3 (D-773): the most units one customer buys in a business day; null: no limit."),
    region: Region.nullable().describe("BT T3 (D-773): where it works; null or `global`: everywhere (no warning)."),
    regionNote: z.string().nullable(),
    sent30: z.number().int(),
    failed30: z.number().int(),
    revoked30: z.number().int(),
    version: z.number().int().nullable(),
  }),
  "A digital product and how it is delivered (CG3 W3-T7).",
);

export const PoolSchema = component(
  "CodePool",
  z.object({
    id: IdSchema,
    name: z.string(),
    lowAlertAt: z.number().int(),
    available: z.number().int(),
    held: z.number().int(),
    sold: z.number().int(),
    revoked: z.number().int(),
    voided: z.number().int(),
    soldThirtyDays: z.number().int(),
    expiringThirtyDays: z.number().int(),
    lastImportAt: InstantSchema.nullable(),
    isLow: z.boolean(),
    usedBy: z.array(z.object({ productId: IdSchema, name: z.string() })),
  }),
  "A sealed pool of codes (CG3 W3-T7).",
);

const CodeRowSchema = z.object({
  id: IdSchema,
  mask: z.string().describe("First and last four characters; the code itself is never returned."),
  status: CodeStatus,
  expiresOn: z.string().nullable(),
  saleId: IdSchema.nullable(),
  saleNumber: z.string().nullable(),
  customerId: IdSchema.nullable(),
  customerName: z.string().nullable(),
  importId: IdSchema.nullable(),
  batchRef: z.string().nullable(),
  unitCost: Cost.nullable().describe("BT T4 (D-762): the code's cost in the business currency; null: unknown (a batch from before T4)."),
  defectReason: z.string().nullable(),
});

const ImportResultSchema = z.object({
  importId: IdSchema.nullable().describe("Null on a dry run."),
  added: z.number().int(),
  found: z.number().int(),
  duplicatesInFile: z.number().int(),
  alreadyInPool: z.number().int(),
  toAdd: z.number().int(),
  sample: z.array(z.string()).describe("The first five new codes, masked."),
  errors: z.array(z.object({ line: z.number().int(), message: z.string() })),
});

const LogRowSchema = z.object({
  id: IdSchema,
  fulfilmentId: IdSchema,
  at: InstantSchema,
  state: z.enum(["delivered", "failed", "retrying", "pending", "stopped", "skipped"]),
  event: z.enum(["code.sent", "link.sent", "credit.added", "provision.create", "provision.revoke", "code.revoke", "link.revoke", "credit.revoke"]),
  destination: z.string(),
  response: z.string().nullable(),
  durationMs: z.number().int().nullable(),
  tries: z.number().int(),
  maxTries: z.number().int(),
  productName: z.string(),
  saleId: IdSchema,
  saleNumber: z.string(),
  customerId: IdSchema.nullable(),
  resendable: z.boolean(),
});

const LogDetailSchema = LogRowSchema.extend({
  customerName: z.string().nullable(),
  request: z.string().describe("What was sent; a code is masked and a secret never appears."),
  responseBody: z.string(),
  signatureHeader: z.string().nullable(),
  nextTryAt: InstantSchema.nullable(),
  attempts: z.array(z.object({ id: IdSchema, at: InstantSchema, state: z.string(), event: z.string(), destination: z.string(), response: z.string().nullable() })),
});

export const PublicDownloadSchema = component(
  "PublicDownload",
  z.object({
    state: z.enum(["ok", "expired", "used_up", "refunded", "not_found", "held", "declined"]).describe("BT T2 (D-772): `held` waits for the shop's review, `declined` was rejected in it; neither carries a code, file or credit."),
    shop: z.object({ name: z.string(), phone: z.string().nullable(), email: z.string().nullable() }),
    kind: DeliveryKind.nullable(),
    product: z.string().nullable(),
    saleNumber: z.string().nullable(),
    boughtAt: InstantSchema.nullable(),
    file: z.object({ name: z.string(), size: z.number().int(), contentType: z.string().nullable() }).nullable(),
    downloadsLeft: z.number().int().nullable(),
    maxDownloads: z.number().int().nullable(),
    expiresOn: z.string().nullable(),
    code: z.string().nullable(),
    instructions: z.string().nullable(),
    credit: z.object({ amount: z.string(), unit: z.string(), expiresOn: z.string().nullable() }).nullable(),
    region: z.string().nullable().describe("BT T3 (D-773): where it works, as the receipt printed it (\"Works only in USA\"); null: everywhere."),
  }),
  "What a download link shows (CG3 W3-T7, DG6).",
);

const ItemBody = z.object({
  delivery: DeliveryKind,
  poolId: IdSchema.nullable().optional(),
  printOnReceipt: z.boolean().optional(),
  instructions: z.string().trim().max(1000).nullable().optional(),
  linkHours: z.union([z.literal(24), z.literal(72), z.literal(168), z.literal(720)]).optional(),
  maxDownloads: z.number().int().min(1).max(100).optional(),
  provider: z.object({ url: z.string().url().max(500), undoOnRefund: z.boolean().optional() }).nullable().optional(),
  credit: z.object({ amount: decimalIn("money", { gt: 0 }), unit: CreditUnit, expiresDays: z.number().int().min(1).max(3650).nullable().optional() }).nullable().optional(),
  channels: ChannelsSchema.partial().optional(),
  file: z.object({ key: z.string().max(1024), name: z.string().max(200), size: z.number().int().min(0), contentType: z.string().max(120).nullable() }).nullable().optional().describe("What the file upload route answered; omitted keeps the current file."),
  dailyLimit: z.number().int().min(1).max(1000).nullable().optional().describe("BT T3 (D-773): a digital goods shop's; null clears, omitted keeps."),
  region: Region.nullable().optional(),
  regionNote: z.string().trim().max(120).nullable().optional(),
  version: Version,
});

export const digitalProductListContract = defineRoute({
  id: "digital.products.list",
  method: "GET",
  path: "/api/v1/digital/products",
  ...READ,
  querystring: listQuery({ search: z.string().trim().max(200).optional(), readiness: z.enum(["ready", "not_set_up"]).optional() }),
  summary: "The products of kind Digital with their delivery setup",
  response: listPage(DigitalItemSchema, { lowPools: z.number().int().describe("Pools at or under their alert (the tab badge).") }),
});

export const digitalProductGetContract = defineRoute({ id: "digital.products.get", method: "GET", path: "/api/v1/digital/products/:productId", ...READ, params: ProductParams, summary: "One digital product's delivery setup", response: DigitalItemSchema });

export const digitalProductSaveContract = defineRoute({
  id: "digital.products.save",
  method: "PUT",
  path: "/api/v1/digital/products/:productId",
  ...WRITE,
  params: ProductParams,
  body: ItemBody,
  summary: "Save how a digital product is delivered (new sales only)",
  description: "A provider address must be https. A provider secret made by this save is answered once in `secret` and never again. 412 when it changed since read; 409 `not_digital` for a product whose kind is not Digital.",
  response: z.object({ item: DigitalItemSchema, secret: z.string().nullable() }),
});

export const digitalSecretRollContract = defineRoute({ id: "digital.products.rollSecret", method: "POST", path: "/api/v1/digital/products/:productId/roll-secret", ...WRITE, params: ProductParams, summary: "Roll the provider's signing secret", description: "The new secret is answered once.", response: z.object({ secret: z.string() }) });

export const digitalProviderTestContract = defineRoute({
  id: "digital.products.test",
  method: "POST",
  path: "/api/v1/digital/products/:productId/test",
  ...WRITE,
  params: ProductParams,
  summary: "Send the provider one signed test call",
  response: z.object({ ok: z.boolean(), response: z.string(), durationMs: z.number().int() }),
});

export const poolListContract = defineRoute({ id: "digital.pools.list", method: "GET", path: "/api/v1/digital/pools", ...READ, summary: "The code pools", response: z.object({ items: z.array(PoolSchema) }) });
export const poolGetContract = defineRoute({ id: "digital.pools.get", method: "GET", path: "/api/v1/digital/pools/:id", ...READ, params: IdParams, summary: "One pool with its counts", response: PoolSchema });
export const poolCreateContract = defineRoute({ id: "digital.pools.create", method: "POST", path: "/api/v1/digital/pools", ...WRITE, status: 201, body: z.object({ name: z.string().trim().min(1).max(120), lowAlertAt: z.number().int().min(0).max(100000).optional() }), summary: "Make a pool", response: PoolSchema });
export const poolUpdateContract = defineRoute({ id: "digital.pools.update", method: "PUT", path: "/api/v1/digital/pools/:id", ...WRITE, params: IdParams, body: z.object({ name: z.string().trim().min(1).max(120).optional(), lowAlertAt: z.number().int().min(0).max(100000).optional() }), summary: "Rename a pool or change its alert", response: PoolSchema });

export const poolCodesContract = defineRoute({
  id: "digital.pools.codes",
  method: "GET",
  path: "/api/v1/digital/pools/:id/codes",
  ...READ,
  params: IdParams,
  querystring: listQuery({ status: CodeStatus.optional() }),
  summary: "The codes of a pool, masked",
  response: listPage(CodeRowSchema, { statusCounts: z.record(z.string(), z.number().int()) }),
});

export const poolImportsContract = defineRoute({
  id: "digital.pools.imports",
  method: "GET",
  path: "/api/v1/digital/pools/:id/imports",
  ...READ,
  params: IdParams,
  summary: "The files brought into a pool",
  response: z.object({
    items: z.array(
      z.object({
        id: IdSchema,
        at: InstantSchema,
        fileName: z.string().nullable(),
        batchRef: z.string().nullable(),
        added: z.number().int(),
        skipped: z.number().int(),
        byName: z.string().nullable(),
        supplierId: IdSchema.nullable(),
        supplierName: z.string().nullable(),
        currency: z.string().nullable(),
        unitCost: Cost.nullable().describe("In `currency`; null: unknown."),
        exchangeRate: Cost.nullable(),
        claimId: IdSchema.nullable().describe("BT T5 (D-762): the claim whose replacement codes this batch brought."),
      }),
    ),
  }),
});

export const poolImportContract = defineRoute({
  id: "digital.pools.import",
  method: "POST",
  path: "/api/v1/digital/pools/:id/import",
  ...WRITE,
  params: IdParams,
  body: z.object({
    text: z.string().max(4_000_000),
    fileName: z.string().max(200).nullable().optional(),
    batchRef: z.string().trim().max(80).nullable().optional(),
    dryRun: z.boolean().optional(),
    // BT T4 (D-762): one entry per batch.
    supplierId: IdSchema.nullable().optional(),
    currency: z.string().trim().regex(/^[A-Za-z]{3}$/, "A three-letter currency code").nullable().optional(),
    unitCost: decimalIn("cost", { min: 0 }).nullable().optional(),
    exchangeRate: decimalIn("cost", { gt: 0 }).nullable().optional().describe("Business currency per one `currency`; needed when it is not the business's."),
  }),
  summary: "Read a supplier's file and seal its codes into the pool",
  description: "One code a line, or a CSV with a `code` column and optionally `expires` and `pin`. Duplicates (in the file or in any pool) are skipped and counted. `dryRun` answers the counts and five masked samples and writes nothing. At most 20,000 codes.",
  response: ImportResultSchema,
});

export const poolVoidContract = defineRoute({
  id: "digital.pools.void",
  method: "POST",
  path: "/api/v1/digital/pools/:id/void",
  ...WRITE,
  params: IdParams,
  body: z.object({ ids: z.array(IdSchema).min(1).max(1000) }),
  summary: "Void available codes",
  description: "Only codes still available are voided; a sold code is revoked by its refund.",
  response: z.object({ voided: z.number().int() }),
});

export const fulfilmentLogContract = defineRoute({
  id: "digital.fulfilments.list",
  method: "GET",
  path: "/api/v1/digital/fulfilments",
  ...READ,
  querystring: listQuery({ search: z.string().trim().max(200).optional(), status: z.enum(["all", "delivered", "failed", "retrying", "pending", "stopped", "skipped"]).optional(), range: z.enum(["1h", "24h", "7d", "30d"]).optional(), productId: IdSchema.optional() }),
  summary: "The fulfilment log: every try of every delivery and revocation",
  response: listPage(LogRowSchema, { counts: z.record(z.string(), z.number().int()), chart: z.object({ buckets: z.array(z.object({ label: z.string(), ok: z.number().int(), failed: z.number().int() })), delivered: z.number().int(), failed: z.number().int() }) }),
});

export const fulfilmentGetContract = defineRoute({ id: "digital.fulfilments.get", method: "GET", path: "/api/v1/digital/fulfilments/:id", ...READ, params: IdParams, summary: "One log row with its request, answer and the delivery's other tries", description: ":id is the log row's (attempt) id.", response: LogDetailSchema });
export const fulfilmentResendContract = defineRoute({ id: "digital.fulfilments.resend", method: "POST", path: "/api/v1/digital/fulfilments/:id/resend", ...FULFIL, params: IdParams, summary: "Send a delivery again", description: ":id is the delivery's id (`fulfilmentId`). Starts a fresh set of six tries with the same code or link. 409 `revoked` for a refunded purchase.", response: z.object({ ok: z.literal(true) }) });

// ── BT T2 Digital Goods (D-772): hold for review ─────────────────────────────────────────────────────────────────

const APPROVE = { auth: MEMBER, permission: "digital.approve", rateLimit: { action: "digital:approve", preset: "moderate" }, idempotency: "optional", tags: ["digital"] } as const;
const HoldReason = z.enum(["amount", "first_order", "daily_limit", "blocked"]).describe("BT T3 (D-773): `daily_limit` and `blocked` hold an offline sale that came back over a limit or for a blocked customer.");
const SaleParams = z.object({ saleId: IdSchema });

export const ReviewRulesSchema = component(
  "DigitalReviewRules",
  z.object({
    holdOver: Money.nullable().describe("The digital lines' amount (after discounts, before tax) over which a sale is held; null: no amount rule."),
    holdFirstOrder: z.boolean().describe("Hold a named customer's first sale (a walk-in sale is not held by this rule)."),
    updatedAt: InstantSchema.nullable(),
  }),
  "A digital goods shop's review rule (BT T2, D-772).",
);

const HeldOrderSchema = z.object({
  saleId: IdSchema,
  saleNumber: z.string(),
  soldAt: InstantSchema,
  saleTotal: Money,
  customerId: IdSchema.nullable(),
  customerName: z.string().nullable(),
  reasons: z.array(HoldReason),
  items: z.array(z.object({ fulfilmentId: IdSchema, productName: z.string(), delivery: DeliveryKind, unitNo: z.number().int() })),
});

const DecidedOrderSchema = z.object({
  saleId: IdSchema,
  saleNumber: z.string(),
  decision: z.enum(["approved", "rejected"]),
  reviewedAt: InstantSchema,
  reviewedBy: IdSchema.nullable(),
  note: z.string().nullable(),
  units: z.number().int(),
});

export const reviewRulesGetContract = defineRoute({ id: "digital.review.rules", method: "GET", path: "/api/v1/digital/review/rules", ...READ, summary: "The review rule for digital orders", description: "A digital goods shop's alone (the type-only feature `digital.review`).", response: ReviewRulesSchema });
export const reviewRulesSaveContract = defineRoute({
  id: "digital.review.saveRules",
  method: "PUT",
  path: "/api/v1/digital/review/rules",
  ...WRITE,
  body: z.object({ holdOver: decimalIn("money", { min: 0 }).nullable(), holdFirstOrder: z.boolean() }),
  summary: "Change the review rule for digital orders",
  description: "Saved whole. A sale the rule catches keeps its codes, links and credits back until someone with `digital.approve` approves it.",
  response: ReviewRulesSchema,
});
export const reviewQueueContract = defineRoute({
  id: "digital.fulfilments.held",
  method: "GET",
  path: "/api/v1/digital/review",
  auth: MEMBER,
  permission: "digital.approve",
  rateLimit: { action: "digital:read", preset: "browse" },
  tags: ["digital"],
  summary: "The digital orders waiting for review, and the last decisions",
  description: "Held orders oldest first (every held unit of a sale is one order); decisions of the last 30 days newest first.",
  response: z.object({ held: z.array(HeldOrderSchema), decided: z.array(DecidedOrderSchema) }),
});
export const reviewApproveContract = defineRoute({
  id: "digital.fulfilments.approve",
  method: "POST",
  path: "/api/v1/digital/review/:saleId/approve",
  ...APPROVE,
  params: SaleParams,
  body: z.object({ note: z.string().trim().max(300).nullable().optional() }),
  summary: "Approve a held digital order",
  description: "Every held unit of the sale is delivered on its channels as an unheld sale would be (once). 409 `not_held` when nothing of the sale waits.",
  response: z.object({ approved: z.number().int() }),
});
export const reviewRejectContract = defineRoute({
  id: "digital.fulfilments.reject",
  method: "POST",
  path: "/api/v1/digital/review/:saleId/reject",
  ...APPROVE,
  params: SaleParams,
  body: z.object({ note: z.string().trim().min(1).max(300) }),
  summary: "Reject a held digital order",
  description: "Nothing is delivered; its codes go back to the pool; the receipt says a refund is due (made through a return). 409 `not_held` when nothing of the sale waits.",
  response: z.object({ rejected: z.number().int() }),
});

// ── BT T3 Digital Goods (D-773): customers blocked from digital items ────────────────────────────────────────────

const CustomerBlockSchema = z.object({
  id: IdSchema,
  customerId: IdSchema,
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  reason: z.string(),
  blockedAt: InstantSchema,
  blockedBy: IdSchema.nullable(),
  blockedByName: z.string().nullable(),
  liftedAt: InstantSchema.nullable(),
  liftedBy: IdSchema.nullable(),
  liftedByName: z.string().nullable(),
  liftNote: z.string().nullable(),
});

export const customerBlocksContract = defineRoute({
  id: "digital.review.blocks",
  method: "GET",
  path: "/api/v1/digital/review/blocks",
  auth: MEMBER,
  permission: "digital.approve",
  rateLimit: { action: "digital:read", preset: "browse" },
  tags: ["digital"],
  querystring: z.object({ customerId: IdSchema.optional() }),
  summary: "Customers blocked from digital items",
  description: "The live blocks (newest first) and the last 50 lifted, or one customer's whole history with `customerId`.",
  response: z.object({ live: z.array(CustomerBlockSchema), lifted: z.array(CustomerBlockSchema) }),
});
export const customerBlockAddContract = defineRoute({
  id: "digital.review.blocks.add",
  method: "POST",
  path: "/api/v1/digital/review/blocks",
  ...APPROVE,
  status: 201,
  body: z.object({ customerId: IdSchema, reason: z.string().trim().min(1).max(300) }),
  summary: "Block a customer from digital items",
  description: "Their sales with digital lines are refused at the till; an offline one that comes back is held for review. 409 `already_blocked` while a block is live.",
  response: CustomerBlockSchema,
});
export const customerBlockLiftContract = defineRoute({
  id: "digital.review.blocks.lift",
  method: "POST",
  path: "/api/v1/digital/review/blocks/:id/lift",
  ...APPROVE,
  params: IdParams,
  body: z.object({ note: z.string().trim().max(300).nullable().optional() }),
  summary: "Let a blocked customer buy digital items again",
  description: "The block is closed (who, when, the note), never deleted. 409 `not_blocked` when it was already lifted.",
  response: CustomerBlockSchema,
});

// ── BT T4 Digital Goods (D-762): margin ─────────────────────────────────────────────────────────────────────────

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const MarginGroup = z.enum(["product", "batch", "supplier"]);

const MarginRowSchema = z.object({
  key: z.string(),
  label: z.string(),
  productId: IdSchema.nullable(),
  importId: IdSchema.nullable(),
  supplierId: IdSchema.nullable(),
  units: z.number().int().describe("Codes sold (replacements apart)."),
  replacements: z.number().int().describe("Replacement codes handed out: a cost with no revenue."),
  revenue: Money,
  costedRevenue: Money.describe("The revenue of the units whose cost is known: the margin's base."),
  knownCost: Money,
  margin: Money.describe("costedRevenue − knownCost."),
  marginPercent: Rate.nullable().describe("margin ÷ costedRevenue × 100; null when nothing could be costed."),
  unknownCostUnits: z.number().int().describe("Units from a batch with no cost (before T4): never counted as 0, shown apart."),
});

export const marginReportContract = defineRoute({
  id: "digital.margin.report",
  method: "GET",
  path: "/api/v1/digital/margin",
  ...READ,
  querystring: z.object({ fromDay: Day, toDay: Day, by: MarginGroup.default("product"), productId: IdSchema.optional(), supplierId: IdSchema.optional() }),
  summary: "Digital margin: revenue, known cost and margin by product, batch or supplier",
  description: "Every code delivered on a sale of the period (by the sale's day, UTC), sold or later found defective; a refunded one counts nothing. A unit from a batch with no cost is counted in `unknownCostUnits`, never as 0. At most a year at a time.",
  response: z.object({ fromDay: Day, toDay: Day, by: MarginGroup, currency: z.string(), rows: z.array(MarginRowSchema), totals: MarginRowSchema, truncated: z.boolean() }),
});

// ── BT T5 Digital Goods (D-762): replacement and supplier claims ─────────────────────────────────────────────────

const CLAIMS = { auth: MEMBER, permission: "digital.claims", rateLimit: { action: "digital:claims", preset: "moderate" }, idempotency: "optional", tags: ["digital"] } as const;
const CLAIMS_READ = { auth: MEMBER, permission: "digital.claims", rateLimit: { action: "digital:read", preset: "browse" }, tags: ["digital"] } as const;
const Key = z.string().trim().min(8).max(80).regex(/^[A-Za-z0-9:_.-]+$/, "Letters, digits or :_.-").describe("The caller's idempotency key: a retry with the same key answers the same row.");

const ReplacementSchema = z.object({
  id: IdSchema,
  fulfilmentId: IdSchema,
  saleId: IdSchema,
  oldCode: z.object({ id: IdSchema, mask: z.string() }),
  newCode: z.object({ id: IdSchema, mask: z.string() }),
  reason: z.string(),
  unitCost: Cost.nullable(),
  createdAt: InstantSchema,
  replayed: z.boolean().describe("True when this is an earlier replacement answered again for the same key."),
});

export const replaceCodeContract = defineRoute({
  id: "digital.review.replace",
  method: "POST",
  path: "/api/v1/digital/fulfilments/:id/replace",
  ...CLAIMS,
  params: IdParams,
  body: z.object({ reason: z.string().trim().min(1).max(300), idempotencyKey: Key }),
  summary: "Replace a defective code with another from the same pool",
  description: ":id is the delivery's id. One transaction: the old code `defective` with the reason, a new code of the same pool sold to the same delivery, the delivery queued again (the receipt line names the new code). 409 `pool_empty` (nothing changes), `held`, `rejected`, `revoked`, `not_code`, `no_code`, `key_reused`.",
  response: ReplacementSchema,
});

export const replacementsContract = defineRoute({
  id: "digital.review.replacements",
  method: "GET",
  path: "/api/v1/digital/replacements",
  ...CLAIMS_READ,
  querystring: z.object({ saleId: IdSchema.optional(), fulfilmentId: IdSchema.optional() }),
  summary: "The replacements of a sale's or a delivery's codes, newest first (at most 200)",
  response: z.object({ replacements: z.array(ReplacementSchema) }),
});

const ClaimStatus = z.enum(["open", "partly_settled", "settled", "rejected"]);
const ClaimSchema = z.object({
  id: IdSchema,
  supplierId: IdSchema,
  supplierName: z.string().nullable(),
  importId: IdSchema,
  batchRef: z.string().nullable(),
  status: ClaimStatus,
  codesClaimed: z.number().int(),
  codesRecovered: z.number().int(),
  amount: Money,
  recoveredAmount: Money,
  outstanding: Money.describe("0 once settled or rejected."),
  valuePerCode: Money,
  currency: z.string(),
  note: z.string().nullable(),
  rejectReason: z.string().nullable(),
  createdAt: InstantSchema,
  closedAt: InstantSchema.nullable(),
  version: z.number().int(),
  codes: z.array(z.object({ id: IdSchema, mask: z.string(), unitCost: Cost.nullable(), defectReason: z.string().nullable() })),
  recoveries: z.array(
    z.object({
      id: IdSchema,
      kind: z.enum(["codes", "money"]),
      amount: Money,
      codes: z.number().int(),
      importId: IdSchema.nullable(),
      accountId: IdSchema.nullable(),
      method: z.string().nullable(),
      reference: z.string().nullable(),
      note: z.string().nullable(),
      receivedAt: InstantSchema,
      posted: z.boolean(),
    }),
  ),
});
const ClaimParams = z.object({ id: IdSchema });

export const claimsContract = defineRoute({
  id: "digital.review.claims",
  method: "GET",
  path: "/api/v1/digital/claims",
  ...CLAIMS_READ,
  querystring: z.object({ status: ClaimStatus.optional(), supplierId: IdSchema.optional() }),
  summary: "Supplier claims for defective codes, newest first (at most 200)",
  response: z.object({ claims: z.array(ClaimSchema) }),
});

export const claimGetContract = defineRoute({ id: "digital.review.claims.get", method: "GET", path: "/api/v1/digital/claims/:id", ...CLAIMS_READ, params: ClaimParams, summary: "One supplier claim with its codes and recoveries", response: ClaimSchema });

export const claimOpenContract = defineRoute({
  id: "digital.review.claims.open",
  method: "POST",
  path: "/api/v1/digital/claims",
  ...CLAIMS,
  status: 201,
  body: z.object({ importId: IdSchema, codeIds: z.array(IdSchema).min(1).max(1000), amount: decimalIn("money", { min: 0 }).nullable().optional(), note: z.string().trim().max(500).nullable().optional(), idempotencyKey: Key.optional() }),
  summary: "Claim a batch's defective codes from its supplier",
  description: "Every code must be `defective` and of the batch, and on no other claim (409 `not_defective`, `already_claimed`). No amount: the codes' known costs added up (400 when one is unknown). 400 when the batch has no supplier.",
  response: ClaimSchema,
});

export const claimRecoverContract = defineRoute({
  id: "digital.review.claims.recover",
  method: "POST",
  path: "/api/v1/digital/claims/:id/recoveries",
  ...CLAIMS,
  params: ClaimParams,
  body: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("codes"), text: z.string().min(1).max(4_000_000), fileName: z.string().max(200).nullable().optional(), batchRef: z.string().trim().max(80).nullable().optional(), idempotencyKey: Key }),
    z.object({
      kind: z.literal("money"),
      amount: decimalIn("money", { gt: 0 }),
      locationId: IdSchema.describe("The branch the money came in at (its cash by default)."),
      accountId: IdSchema.nullable().optional(),
      method: z.string().trim().max(60).nullable().optional(),
      reference: z.string().trim().max(120).nullable().optional(),
      note: z.string().trim().max(500).nullable().optional(),
      receivedOn: Day.nullable().optional(),
      idempotencyKey: Key,
    }),
  ]),
  summary: "Record what the supplier gave back on a claim: replacement codes or money",
  description: "Codes come in as their own batch of the claim's pool at no cost, each worth the claim's value per code; money goes into a cash or bank account (at most what is outstanding) and posts Dr the account, Cr cost of goods after commit. 409 `claim_closed` once settled or rejected.",
  response: ClaimSchema,
});

export const claimRejectContract = defineRoute({
  id: "digital.review.claims.reject",
  method: "POST",
  path: "/api/v1/digital/claims/:id/reject",
  ...CLAIMS,
  params: ClaimParams,
  body: z.object({ reason: z.string().trim().min(1).max(300) }),
  summary: "The supplier refused the claim",
  description: "The claim closes; what was not recovered is written off. 409 `claim_closed`.",
  response: ClaimSchema,
});

const ClaimTotalsSchema = z.object({
  claims: z.number().int(),
  claimed: Money,
  recoveredCodes: Money,
  recoveredMoney: Money,
  recovered: Money,
  outstanding: Money,
  writtenOff: Money,
});

export const claimReconciliationContract = defineRoute({
  id: "digital.review.claims.reconciliation",
  method: "GET",
  path: "/api/v1/digital/claims/reconciliation",
  ...CLAIMS_READ,
  summary: "Claimed, recovered and outstanding, in all and by supplier",
  description: "`payable` is what the business owes the supplier by its purchasing documents (below zero: the supplier holds the business's money).",
  response: z.object({ currency: z.string(), totals: ClaimTotalsSchema, suppliers: z.array(ClaimTotalsSchema.extend({ supplierId: IdSchema, supplierName: z.string().nullable(), payable: Money })) }),
});

export const publicDownloadGetContract = defineRoute({
  id: "digital.public.get",
  method: "GET",
  path: "/api/v1/public/downloads/:token",
  ...PUBLIC,
  rateLimit: { action: "digital-public:read", preset: "browse" },
  params: z.object({ token: Token }),
  summary: "What a download link shows",
  description: "Opening the page counts nothing. An unknown, expired, used-up or refunded link answers 200 with its `state`.",
  response: PublicDownloadSchema,
});

export const publicDownloadCountContract = defineRoute({
  id: "digital.public.download",
  method: "POST",
  path: "/api/v1/public/downloads/:token/download",
  ...PUBLIC,
  rateLimit: { action: "digital-public:download", preset: "strict" },
  params: z.object({ token: Token }),
  summary: "Count one download and answer its signed URL",
  description: "The URL lives two minutes. 409 `expired`, `used_up` or `refunded` when the link has ended.",
  response: z.object({ url: z.string(), downloadsLeft: z.number().int() }),
});

export const DIGITAL_CONTRACTS = [
  digitalProductListContract,
  digitalProductGetContract,
  digitalProductSaveContract,
  digitalSecretRollContract,
  digitalProviderTestContract,
  poolListContract,
  poolGetContract,
  poolCreateContract,
  poolUpdateContract,
  poolCodesContract,
  poolImportsContract,
  poolImportContract,
  poolVoidContract,
  fulfilmentLogContract,
  fulfilmentGetContract,
  fulfilmentResendContract,
  reviewRulesGetContract,
  reviewRulesSaveContract,
  reviewQueueContract,
  reviewApproveContract,
  reviewRejectContract,
  customerBlocksContract,
  customerBlockAddContract,
  customerBlockLiftContract,
  marginReportContract,
  replaceCodeContract,
  replacementsContract,
  claimsContract,
  claimGetContract,
  claimOpenContract,
  claimRecoverContract,
  claimRejectContract,
  claimReconciliationContract,
  publicDownloadGetContract,
  publicDownloadCountContract,
] as const;
