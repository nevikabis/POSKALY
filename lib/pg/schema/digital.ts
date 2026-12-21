import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, cost, idPk, idRef, money, timestamps, table } from "../columns";
import { locations, products } from "./catalog";
import { users as staff } from "./identity";
import { customers, suppliers } from "./parties";
import { saleLines, sales } from "./sales";
import { DIGITAL_REGIONS, REGION_NOTE_MAX, type DigitalRegion } from "../vocab/digital/regions";

/**
 * CG3 W3-T7 (G3.2, G9.1 to G9.3, G9.6, G9.7; design/IN-DG.md DG1 to DG7, RT1 to RT6, flows F9, F10, F12): digital goods,
 * their fulfilment, and rentals.
 *
 * **Digital goods.** A product of kind `digital` has one `digital_items` row saying how it is delivered: a code from a pool,
 * a private file link, a call to the shop's provider, or a service credit. A sale of it makes one `fulfilments` row per unit
 * sold (inside the sale's transaction, from the sale hook); a job then delivers it. Every try is one append-only
 * `fulfilment_attempts` row (the log DG5 reads); a revocation is its own attempt row (`code.revoke`, `provision.revoke`,
 * `link.revoke`), never an edit of the delivery.
 *
 * **Codes are sealed.** `codes` holds each code AES-GCM sealed under the tenant's secrets key (`sealTenantSecret`, the secret
 * name `code:<id>`); nothing in a list or an export reads it back: staff see `mask` (first and last four) and resend from the
 * log. `code_hash` (sha-256 of the normalised code, salted with the tenant) is how a duplicate is found without opening
 * anything. A code taken is `held` then `sold`; a refunded one is `revoked`, never reused.
 *
 * **Rentals.** A product of kind `rental` has one `rental_items` row (periods, prices, deposit, late-fee rule, what the
 * hand-out asks) and, when serials are tracked, `rental_units`. A `rentals` row is one hand-out (RN-0031); `rental_lines`
 * is its append-only money ledger (rent, deposit, late fee, damage, refund). The deposit is a liability
 * (`rental_deposit_liability`), not revenue, until it is applied against a charge.
 */

export const DELIVERY_KINDS = ["code", "file", "provider", "credit"] as const;
export type DeliveryKind = (typeof DELIVERY_KINDS)[number];

/** BT T5 Digital Goods (D-762): `defective` (sold, the customer reported it did not work; a replacement took its place). */
export const CODE_STATUSES = ["available", "held", "sold", "revoked", "void", "defective"] as const;
export type CodeStatus = (typeof CODE_STATUSES)[number];

/**
 * The K6 states plus `skipped` (nothing to send: no channel can reach the customer and the receipt carries it). BT T2 Digital
 * Goods (D-772): `held` (the shop's review rule stopped it: nothing is sent, shown or downloadable until someone approves it)
 * and `rejected` (the review said no: never delivered, its code back in the pool).
 */
export const FULFILMENT_STATUSES = ["pending", "retrying", "delivered", "stopped", "skipped", "held", "rejected"] as const;
export type FulfilmentStatus = (typeof FULFILMENT_STATUSES)[number];

/**
 * BT T2 Digital Goods (D-772): why a sale's digital units wait for review: the digital lines' amount is over the shop's limit,
 * or it is the customer's first order. BT T3 (D-773): an offline sale that came back over the item's daily limit per customer
 * (`daily_limit`), or for a customer blocked from digital items (`blocked`): the money was taken at the till, so the units wait.
 */
export const HOLD_REASONS = ["amount", "first_order", "daily_limit", "blocked"] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

/** BT T3 Digital Goods (D-773): where a code works and the daily limit's bounds (`vocab/digital/regions.ts`). */
export { DIGITAL_REGIONS, MAX_DAILY_LIMIT, REGION_NOTE_MAX, type DigitalRegion } from "../vocab/digital/regions";

export const REVOKE_STATES = ["none", "pending", "done", "failed"] as const;
export type RevokeState = (typeof REVOKE_STATES)[number];

export const ATTEMPT_EVENTS = ["code.sent", "link.sent", "credit.added", "provision.create", "provision.revoke", "code.revoke", "link.revoke", "credit.revoke"] as const;
export type AttemptEvent = (typeof ATTEMPT_EVENTS)[number];

export const ATTEMPT_STATES = ["delivered", "failed", "retrying", "pending", "stopped", "skipped"] as const;
export type AttemptState = (typeof ATTEMPT_STATES)[number];

export const CREDIT_UNITS = ["minutes", "sessions", "birr"] as const;
export type CreditUnit = (typeof CREDIT_UNITS)[number];

export const RENTAL_STATUSES = ["out", "returned", "lost"] as const;
export type RentalStatus = (typeof RENTAL_STATUSES)[number];

export const RENTAL_PERIODS = ["hour", "day", "week"] as const;
export type RentalPeriod = (typeof RENTAL_PERIODS)[number];

export const RENTAL_CONDITIONS = ["good", "damaged", "parts_missing"] as const;
export type RentalCondition = (typeof RENTAL_CONDITIONS)[number];

export const RENTAL_UNIT_STATUSES = ["free", "out", "repair", "retired"] as const;
export type RentalUnitStatus = (typeof RENTAL_UNIT_STATUSES)[number];

export const LATE_FEE_MODES = ["period_price", "fixed_hour", "fixed_day"] as const;
export type LateFeeMode = (typeof LATE_FEE_MODES)[number];

export const RENTAL_LINE_KINDS = ["rent", "extra_rent", "rent_due", "deposit", "late_fee", "damage", "replacement", "refund"] as const;
export type RentalLineKind = (typeof RENTAL_LINE_KINDS)[number];

/** BT T5 Digital Goods (D-762): a claim to the supplier for defective codes, and how it was recovered. */
export const SUPPLIER_CLAIM_STATUSES = ["open", "partly_settled", "settled", "rejected"] as const;
export type SupplierClaimStatus = (typeof SUPPLIER_CLAIM_STATUSES)[number];

export const CLAIM_RECOVERY_KINDS = ["codes", "money"] as const;
export type ClaimRecoveryKind = (typeof CLAIM_RECOVERY_KINDS)[number];

export const POOL_NAME_MAX = 120;
export const DEFAULT_LOW_ALERT = 20;
export const MAX_FULFILMENT_TRIES = 6;
export const LINK_HOURS = [24, 72, 168, 720] as const;
export const DEFAULT_MAX_DOWNLOADS = 5;

/** How a digital product reaches the customer: the channels the shop switched on (the receipt always carries it). */
export interface DeliveryChannelsJson {
  receipt: boolean;
  sms: boolean;
  email: boolean;
  portal: boolean;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

// ── Digital goods ──────────────────────────────────────────────────────────────────────────────────────────────

export const codePools = table(
  "code_pools",
  {
    _id: idPk(),
    name: varchar({ length: POOL_NAME_MAX }).notNull(),
    /** The pool is "low" when the codes available fall to this number or under. */
    lowAlertAt: integer().notNull().default(DEFAULT_LOW_ALERT),
    /** When the low-pool notification last went out: one while the pool stays low (cleared when it is refilled above the alert). */
    lowAlertedAt: at(),
    isActive: boolean().notNull().default(true),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("code_pools_name_key").on(sql`lower(${t.name})`),
    check("code_pools_name_check", sql`btrim(${t.name}) <> ''`),
    check("code_pools_low_alert_check", sql`${t.lowAlertAt} between 0 and 100000`),
    foreignKey({ name: "code_pools_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

/** One file of codes brought in (DG4): the counts and who did it. Append-only. */
export const codeImports = table(
  "code_imports",
  {
    _id: idPk(),
    poolId: idRef().notNull(),
    fileName: varchar({ length: 200 }),
    /** The supplier's invoice number. */
    batchRef: varchar({ length: 80 }),
    added: integer().notNull().default(0),
    /** Repeated inside the file or already in a pool. */
    skipped: integer().notNull().default(0),
    /** BT T4 Digital Goods (D-762): who sold the batch; null for a batch from before T4. */
    supplierId: idRef(),
    /** The currency `unit_cost` is in (ISO 4217); null when no cost was given. */
    currency: varchar({ length: 3 }),
    /** What one code of the batch cost, in `currency`; null: unknown (never 0 for unknown). */
    unitCost: cost(),
    /** Business currency per one `currency` (1 when it is the business's); the codes' cost is `unit_cost × exchange_rate`. */
    exchangeRate: cost(),
    /** BT T5 (D-762): the supplier claim whose replacement codes this batch brought (they cost nothing). No FK: checked on use. */
    claimId: idRef(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("code_imports_pool_idx").on(t.poolId, t.createdAt),
    index("code_imports_supplier_idx").on(t.supplierId, t.createdAt).where(sql`${t.supplierId} is not null`),
    check("code_imports_counts_check", sql`${t.added} >= 0 and ${t.skipped} >= 0`),
    check("code_imports_cost_check", sql`(${t.unitCost} is null or (${t.unitCost} >= 0 and ${t.currency} is not null and ${t.exchangeRate} > 0)) and (${t.currency} is null or ${t.currency} ~ '^[A-Z]{3}$')`),
    foreignKey({ name: "code_imports_supplier_id_fkey", columns: [t.supplierId], foreignColumns: [suppliers._id] }),
    foreignKey({ name: "code_imports_pool_id_fkey", columns: [t.poolId], foreignColumns: [codePools._id] }),
    foreignKey({ name: "code_imports_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

export const codes = table(
  "codes",
  {
    _id: idPk(),
    poolId: idRef().notNull(),
    importId: idRef(),
    status: text().$type<CodeStatus>().notNull().default("available"),
    /** The code, sealed (`sealTenantSecret`, name `code:<id>`, version 1): `key_id`, `ciphertext`, `iv`, `tag`. */
    keyId: text().notNull(),
    ciphertext: text().notNull(),
    iv: text().notNull(),
    tag: text().notNull(),
    /** sha-256 of the normalised code with the tenant's salt: finds a duplicate without opening a code. */
    codeHash: varchar({ length: 64 }).notNull(),
    /** "ABCD…7Q2X": what a list may show. */
    mask: varchar({ length: 24 }).notNull(),
    expiresOn: date({ mode: "string" }),
    /** The delivery the code went to (set when held). */
    fulfilmentId: idRef(),
    saleId: idRef(),
    saleLineId: idRef(),
    customerId: idRef(),
    heldAt: at(),
    soldAt: at(),
    revokedAt: at(),
    voidedAt: at(),
    voidedBy: idRef(),
    /** BT T4 Digital Goods (D-762): the batch's cost of this code in the business currency, fixed when it came in; null: unknown. */
    unitCost: cost(),
    /** BT T5 (D-762): reported not working: when, why, and the delivery it had been sent to (its `fulfilment_id` is cleared). */
    defectiveAt: at(),
    defectReason: varchar({ length: 300 }),
    defectFulfilmentId: idRef(),
    /** The defective code this one replaced (sent to the same delivery). */
    replacementOf: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("codes_hash_key").on(t.codeHash),
    index("codes_import_idx").on(t.importId, t.status).where(sql`${t.importId} is not null`),
    uniqueIndex("codes_fulfilment_key").on(t.fulfilmentId).where(sql`${t.fulfilmentId} is not null`),
    index("codes_take_idx").on(t.poolId, t.status, t.expiresOn, t._id),
    index("codes_sale_idx").on(t.saleId).where(sql`${t.saleId} is not null`),
    check("codes_status_check", oneOf(t.status, CODE_STATUSES)),
    foreignKey({ name: "codes_pool_id_fkey", columns: [t.poolId], foreignColumns: [codePools._id] }),
    foreignKey({ name: "codes_import_id_fkey", columns: [t.importId], foreignColumns: [codeImports._id] }),
    foreignKey({ name: "codes_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const digitalItems = table(
  "digital_items",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    delivery: text().$type<DeliveryKind>().notNull(),
    // code
    poolId: idRef(),
    printOnReceipt: boolean().notNull().default(true),
    instructions: varchar({ length: 1000 }),
    // file
    fileKey: text(),
    fileName: varchar({ length: 200 }),
    fileSizeBytes: integer(),
    fileContentType: varchar({ length: 120 }),
    linkHours: integer().notNull().default(168),
    maxDownloads: integer().notNull().default(DEFAULT_MAX_DOWNLOADS),
    // credit
    creditAmount: money(),
    creditUnit: text().$type<CreditUnit>(),
    creditExpiresDays: integer(),
    channels: jsonb().$type<DeliveryChannelsJson>().notNull().default(sql`'{"receipt":true,"sms":true,"email":true,"portal":true}'::jsonb`),
    /** BT T3 Digital Goods (D-773): the most units one customer may buy in a business day; null: no limit. */
    dailyLimit: integer(),
    /** BT T3 Digital Goods (D-773): where it works (`DIGITAL_REGIONS`); null or `global`: everywhere. */
    region: text().$type<DigitalRegion>(),
    /** What the till and the receipt add to the region ("US Steam accounts only"). */
    regionNote: varchar({ length: REGION_NOTE_MAX }),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("digital_items_product_key").on(t.productId),
    index("digital_items_pool_idx").on(t.poolId).where(sql`${t.poolId} is not null`),
    check("digital_items_delivery_check", oneOf(t.delivery, DELIVERY_KINDS)),
    check("digital_items_credit_unit_check", sql`${t.creditUnit} is null or ${t.creditUnit} in ('minutes', 'sessions', 'birr')`),
    check("digital_items_link_check", sql`${t.linkHours} between 1 and 720 and ${t.maxDownloads} between 1 and 100`),
    check("digital_items_version_check", sql`${t.version} > 0`),
    check("digital_items_daily_limit_check", sql`${t.dailyLimit} is null or ${t.dailyLimit} between 1 and 1000`),
    check("digital_items_region_check", sql`${t.region} is null or ${oneOf(t.region, DIGITAL_REGIONS)}`),
    foreignKey({ name: "digital_items_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "digital_items_pool_id_fkey", columns: [t.poolId], foreignColumns: [codePools._id] }),
    foreignKey({ name: "digital_items_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

/** The shop's provider call for an item: one HTTPS address and its signing secret (a tenant secret reference). */
export const provisionEndpoints = table(
  "provision_endpoints",
  {
    _id: idPk(),
    itemId: idRef().notNull(),
    url: varchar({ length: 500 }).notNull(),
    /** `tenant-secret:digital.endpoint.<id>#n`: the signing secret, never read back. */
    secretRef: text().notNull(),
    /** Sends `revoke` to the same address when a sale is refunded. */
    undoOnRefund: boolean().notNull().default(false),
    lastTestAt: at(),
    lastTestOk: boolean(),
    lastTestResponse: varchar({ length: 40 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("provision_endpoints_item_key").on(t.itemId),
    check("provision_endpoints_url_check", sql`${t.url} like 'https://%'`),
    foreignKey({ name: "provision_endpoints_item_id_fkey", columns: [t.itemId], foreignColumns: [digitalItems._id] }),
  ],
);

/** One unit of a digital product sold: what is to be delivered, to whom, and where it stands. */
export const fulfilments = table(
  "fulfilments",
  {
    _id: idPk(),
    itemId: idRef().notNull(),
    productId: idRef().notNull(),
    productName: varchar({ length: 200 }).notNull(),
    saleId: idRef().notNull(),
    saleLineId: idRef().notNull(),
    saleNumber: varchar({ length: 40 }).notNull(),
    /** Which unit of the line (a line of 3 makes 1, 2 and 3). */
    unitNo: integer().notNull().default(1),
    customerId: idRef(),
    locationId: idRef(),
    delivery: text().$type<DeliveryKind>().notNull(),
    status: text().$type<FulfilmentStatus>().notNull().default("pending"),
    tries: integer().notNull().default(0),
    nextTryAt: at(),
    lastError: varchar({ length: 300 }),
    /** The customer's phone or email, masked in the middle: what the log shows. */
    destination: varchar({ length: 200 }),
    /** The channels that carried it ("sms", "email", "portal"; the receipt always does). */
    deliveredVia: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    // file
    downloadToken: varchar({ length: 40 }),
    linkExpiresAt: at(),
    maxDownloads: integer(),
    downloadsUsed: integer().notNull().default(0),
    // credit
    creditAmount: money(),
    creditUnit: text().$type<CreditUnit>(),
    creditExpiresOn: date({ mode: "string" }),
    /** What the customer is told on the receipt (the code, the masked line, the link): a short text, never a sealed value. */
    receiptLine: varchar({ length: 300 }),
    deliveredAt: at(),
    revokeState: text().$type<RevokeState>().notNull().default("none"),
    revokedAt: at(),
    revokeTries: integer().notNull().default(0),
    /** BT T2 Digital Goods (D-772): why it was held for review (`HOLD_REASONS`); empty when it never was. */
    holdReasons: jsonb().$type<HoldReason[]>().notNull().default(sql`'[]'::jsonb`),
    /** Who approved or rejected it, when, and the note they wrote. */
    reviewedBy: idRef(),
    reviewedAt: at(),
    reviewNote: varchar({ length: 300 }),
    /** BT T3 Digital Goods (D-773): the sale's business day (the shop's clock; an offline sale's own day): the daily limit's day. */
    soldOn: date({ mode: "string" }),
    /** BT T3 Digital Goods (D-773): where it works, as the receipt, the message and the link page say it, fixed at the sale. */
    regionLine: varchar({ length: 160 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("fulfilments_unit_key").on(t.saleLineId, t.unitNo),
    uniqueIndex("fulfilments_token_key").on(t.downloadToken).where(sql`${t.downloadToken} is not null`),
    index("fulfilments_sale_idx").on(t.saleId),
    index("fulfilments_log_idx").on(t.createdAt),
    index("fulfilments_due_idx").on(t.nextTryAt).where(sql`${t.status} in ('pending', 'retrying')`),
    index("fulfilments_held_idx").on(t.createdAt).where(sql`${t.status} = 'held'`),
    index("fulfilments_daily_idx").on(t.customerId, t.productId, t.soldOn).where(sql`${t.customerId} is not null and ${t.soldOn} is not null`),
    check("fulfilments_status_check", oneOf(t.status, FULFILMENT_STATUSES)),
    check("fulfilments_revoke_check", oneOf(t.revokeState, REVOKE_STATES)),
    check("fulfilments_delivery_check", oneOf(t.delivery, DELIVERY_KINDS)),
    check("fulfilments_counts_check", sql`${t.tries} >= 0 and ${t.downloadsUsed} >= 0 and ${t.unitNo} >= 1`),
    foreignKey({ name: "fulfilments_item_id_fkey", columns: [t.itemId], foreignColumns: [digitalItems._id] }),
    foreignKey({ name: "fulfilments_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "fulfilments_sale_line_id_fkey", columns: [t.saleLineId], foreignColumns: [saleLines._id] }),
    foreignKey({ name: "fulfilments_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "fulfilments_reviewed_by_fkey", columns: [t.reviewedBy], foreignColumns: [staff.id] }),
  ],
);

/**
 * BT T2 Digital Goods (D-772): the shop's review rule, one row per business (none: nothing is held). A sale whose digital lines
 * come to more than `hold_over`, or a named customer's first sale when `hold_first_order` is on, keeps its codes, links and
 * credits back until someone with `digital.approve` approves it. Read only while the type-only feature `digital.review` is on.
 */
export const digitalReviewRules = table(
  "digital_review_rules",
  {
    _id: idPk(),
    /** The digital lines' amount (after discounts, before tax) over which a sale is held; null: no amount rule. */
    holdOver: money(),
    holdFirstOrder: boolean().notNull().default(false),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("digital_review_rules_one_row_key").on(sql`(true)`),
    check("digital_review_rules_hold_over_check", sql`${t.holdOver} is null or ${t.holdOver} >= 0`),
    foreignKey({ name: "digital_review_rules_updated_by_fkey", columns: [t.updatedBy], foreignColumns: [staff.id] }),
  ],
);

/**
 * BT T3 Digital Goods (D-773): a customer blocked from buying digital items (a chargeback, a reseller, a stolen card). One live
 * block per customer; lifting closes the row (who, when, why), never deletes it. A live block refuses a sale with digital lines
 * at the till; an offline sale that comes back with one is held for review. Read only while `digital.review` is on.
 */
export const digitalCustomerBlocks = table(
  "digital_customer_blocks",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    reason: varchar({ length: 300 }).notNull(),
    blockedBy: idRef(),
    blockedAt: at().notNull(),
    liftedBy: idRef(),
    liftedAt: at(),
    liftNote: varchar({ length: 300 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("digital_customer_blocks_live_key").on(t.customerId).where(sql`${t.liftedAt} is null`),
    index("digital_customer_blocks_customer_idx").on(t.customerId, t.blockedAt),
    check("digital_customer_blocks_reason_check", sql`btrim(${t.reason}) <> ''`),
    foreignKey({ name: "digital_customer_blocks_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "digital_customer_blocks_blocked_by_fkey", columns: [t.blockedBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "digital_customer_blocks_lifted_by_fkey", columns: [t.liftedBy], foreignColumns: [staff.id] }),
  ],
);

/**
 * BT T3 Digital Goods (D-773): one row per customer, item and business day that had a sale under a daily limit: the units the day
 * held after the last one. Every such sale writes its row in the sale's own transaction, so two sales for the same customer and
 * item at once meet on it: under REPEATABLE READ the later one fails and runs again on a snapshot that sees the first, and so
 * counts its units (`daily-limits.ts`). The units are counted from `fulfilments` each time; the row is the turn.
 */
export const digitalDailyTallies = table(
  "digital_daily_tallies",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    productId: idRef().notNull(),
    day: date({ mode: "string" }).notNull(),
    units: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("digital_daily_tallies_key").on(t.customerId, t.productId, t.day),
    check("digital_daily_tallies_units_check", sql`${t.units} >= 0`),
    foreignKey({ name: "digital_daily_tallies_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "digital_daily_tallies_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

/** Every try of a delivery or a revocation (DG5). Append-only: a try is never edited. */
export const fulfilmentAttempts = table(
  "fulfilment_attempts",
  {
    _id: idPk(),
    fulfilmentId: idRef().notNull(),
    event: text().$type<AttemptEvent>().notNull(),
    state: text().$type<AttemptState>().notNull(),
    tryNo: integer().notNull().default(1),
    /** Masked phone or email, or the provider address. */
    destination: varchar({ length: 500 }),
    /** "200", an error code or "Timeout". */
    responseCode: varchar({ length: 40 }),
    /** The first 2,000 characters of the answer. */
    responseBody: text(),
    /** What was sent, with the code masked and the signature left out. */
    requestBody: text(),
    signatureHeader: varchar({ length: 200 }),
    durationMs: integer(),
    nextTryAt: at(),
    at: at().notNull().defaultNow(),
  },
  (t) => [
    index("fulfilment_attempts_fulfilment_idx").on(t.fulfilmentId, t.at),
    index("fulfilment_attempts_log_idx").on(t.at),
    check("fulfilment_attempts_event_check", oneOf(t.event, ATTEMPT_EVENTS)),
    check("fulfilment_attempts_state_check", oneOf(t.state, ATTEMPT_STATES)),
    foreignKey({ name: "fulfilment_attempts_fulfilment_id_fkey", columns: [t.fulfilmentId], foreignColumns: [fulfilments._id] }),
  ],
);

// ── BT T5 Digital Goods (D-762): replacement and supplier claims ──────────────────────────────────────────────────

/**
 * One defective code replaced (one transaction): the old code `defective` with its reason, a new code of the same pool sent to the
 * same delivery by the worker. `idempotency_key` makes a retry the same replacement. When the new code's cost is known, the
 * `digital_replacement` journal (Dr cost of goods, Cr inventory) posts after commit; `posted_at` marks it.
 */
export const digitalReplacements = table(
  "digital_replacements",
  {
    _id: idPk(),
    fulfilmentId: idRef().notNull(),
    saleId: idRef().notNull(),
    oldCodeId: idRef().notNull(),
    newCodeId: idRef().notNull(),
    reason: varchar({ length: 300 }).notNull(),
    /** The new code's cost (business currency); null: unknown, books nothing. */
    unitCost: cost(),
    locationId: idRef(),
    idempotencyKey: varchar({ length: 80 }).notNull(),
    postedAt: at(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("digital_replacements_key").on(t.idempotencyKey),
    uniqueIndex("digital_replacements_old_code_key").on(t.oldCodeId),
    index("digital_replacements_fulfilment_idx").on(t.fulfilmentId, t.createdAt),
    index("digital_replacements_unposted_idx").on(t._id).where(sql`${t.postedAt} is null`),
    check("digital_replacements_reason_check", sql`btrim(${t.reason}) <> ''`),
    foreignKey({ name: "digital_replacements_fulfilment_id_fkey", columns: [t.fulfilmentId], foreignColumns: [fulfilments._id] }),
    foreignKey({ name: "digital_replacements_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "digital_replacements_old_code_id_fkey", columns: [t.oldCodeId], foreignColumns: [codes._id] }),
    foreignKey({ name: "digital_replacements_new_code_id_fkey", columns: [t.newCodeId], foreignColumns: [codes._id] }),
    foreignKey({ name: "digital_replacements_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

/**
 * A claim to a batch's supplier for its defective codes: what was claimed (`amount`, in the business currency) and what came back
 * (`recovered_amount`: codes valued at the claim's price per code, money at its amount). The status follows the recoveries:
 * `open`, `partly_settled`, `settled` (recovered at least the amount), or `rejected` by the supplier (closed, nothing more taken).
 */
export const digitalSupplierClaims = table(
  "digital_supplier_claims",
  {
    _id: idPk(),
    supplierId: idRef().notNull(),
    importId: idRef().notNull(),
    status: text().$type<SupplierClaimStatus>().notNull().default("open"),
    codesClaimed: integer().notNull(),
    codesRecovered: integer().notNull().default(0),
    amount: money().notNull(),
    recoveredAmount: money().notNull().default(0),
    note: varchar({ length: 500 }),
    rejectReason: varchar({ length: 300 }),
    closedAt: at(),
    closedBy: idRef(),
    idempotencyKey: varchar({ length: 80 }),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("digital_supplier_claims_key").on(t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
    index("digital_supplier_claims_supplier_idx").on(t.supplierId, t.createdAt),
    index("digital_supplier_claims_status_idx").on(t.status, t.createdAt),
    check("digital_supplier_claims_status_check", oneOf(t.status, SUPPLIER_CLAIM_STATUSES)),
    check("digital_supplier_claims_counts_check", sql`${t.codesClaimed} >= 1 and ${t.codesRecovered} >= 0`),
    check("digital_supplier_claims_amounts_check", sql`${t.amount} >= 0 and ${t.recoveredAmount} >= 0`),
    check("digital_supplier_claims_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "digital_supplier_claims_supplier_id_fkey", columns: [t.supplierId], foreignColumns: [suppliers._id] }),
    foreignKey({ name: "digital_supplier_claims_import_id_fkey", columns: [t.importId], foreignColumns: [codeImports._id] }),
    foreignKey({ name: "digital_supplier_claims_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "digital_supplier_claims_closed_by_fkey", columns: [t.closedBy], foreignColumns: [staff.id] }),
  ],
);

/** The defective codes a claim names: each code is claimed once. */
export const digitalSupplierClaimCodes = table(
  "digital_supplier_claim_codes",
  {
    _id: idPk(),
    claimId: idRef().notNull(),
    codeId: idRef().notNull(),
    /** The code's cost when claimed (business currency); null: unknown. */
    unitCost: cost(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("digital_supplier_claim_codes_code_key").on(t.codeId),
    index("digital_supplier_claim_codes_claim_idx").on(t.claimId),
    foreignKey({ name: "digital_supplier_claim_codes_claim_id_fkey", columns: [t.claimId], foreignColumns: [digitalSupplierClaims._id] }),
    foreignKey({ name: "digital_supplier_claim_codes_code_id_fkey", columns: [t.codeId], foreignColumns: [codes._id] }),
  ],
);

/**
 * What a supplier gave back on a claim, append-only: replacement `codes` (a batch brought into the pool at no cost) or `money`
 * (into a cash or bank account; the `digital_claim_recovery` journal, Dr the account / Cr cost of goods, posts after commit).
 */
export const digitalSupplierClaimRecoveries = table(
  "digital_supplier_claim_recoveries",
  {
    _id: idPk(),
    claimId: idRef().notNull(),
    kind: text().$type<ClaimRecoveryKind>().notNull(),
    /** The value it settles (business currency): money's amount, or codes × the claim's price per code. */
    amount: money().notNull(),
    codes: integer().notNull().default(0),
    /** `codes`: the batch the replacement codes came in as. */
    importId: idRef(),
    /** `money`: the cash or bank account it came into, and the branch the journal names. */
    accountId: idRef(),
    accountLocationId: idRef(),
    locationId: idRef(),
    method: varchar({ length: 60 }),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 500 }),
    receivedAt: at().notNull(),
    idempotencyKey: varchar({ length: 80 }).notNull(),
    postedAt: at(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("digital_supplier_claim_recoveries_key").on(t.claimId, t.idempotencyKey),
    index("digital_supplier_claim_recoveries_claim_idx").on(t.claimId, t.createdAt),
    index("digital_supplier_claim_recoveries_unposted_idx").on(t._id).where(sql`${t.postedAt} is null and ${t.kind} = 'money'`),
    check("digital_supplier_claim_recoveries_kind_check", oneOf(t.kind, CLAIM_RECOVERY_KINDS)),
    check("digital_supplier_claim_recoveries_amount_check", sql`${t.amount} >= 0 and ${t.codes} >= 0`),
    check("digital_supplier_claim_recoveries_shape_check", sql`(${t.kind} = 'money' and ${t.amount} > 0 and ${t.accountId} is not null) or (${t.kind} = 'codes' and ${t.codes} > 0 and ${t.importId} is not null)`),
    foreignKey({ name: "digital_supplier_claim_recoveries_claim_id_fkey", columns: [t.claimId], foreignColumns: [digitalSupplierClaims._id] }),
    foreignKey({ name: "digital_supplier_claim_recoveries_import_id_fkey", columns: [t.importId], foreignColumns: [codeImports._id] }),
    foreignKey({ name: "digital_supplier_claim_recoveries_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

