import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, qty, rate, timestamps, table } from "../columns";
import { products } from "./catalog";
import { promotions } from "./marketing";
import { suppliers } from "./parties";
import { sales } from "./sales";

/**
 * BT W3 Wholesale (D-765; docs/business-types 04-wholesale "Free goods & scheme settlement"): a supplier's scheme on the
 * goods it supplies, given at the sale and claimed back from the supplier. The type-only feature `wholesale.schemes`.
 *
 * - `supplier_schemes`: one supplier's deal over a period: buy X get Y free (`free_goods`) or a rate off the price (`rate`),
 *   and who funds it (`supplier_share_percent` + `shop_share_percent` = 100). The till gives it through the offer it owns
 *   (`promotion_id`, a buy X get Y or a percent off, stacked on top of the shop's own offers), so the customer is charged
 *   for 10 of the 11 cartons that leave the shelf.
 * - `supplier_scheme_products`: the products the scheme covers.
 * - `supplier_scheme_entries`: what the supplier owes back, append-only: one `accrual` per sale line the scheme reached
 *   (the free units at cost, times the supplier's share; a rate's discount times the share) and one `reversal` per return
 *   line that took them back (below zero), and one for each line of a voided sale (what its returns left). `claim_id` is set once, when a claim takes the entry. Each entry posts its
 *   journal once (`supplier_scheme:entry:<id>`): Dr scheme receivable / Cr supplier scheme income (a reversal the other way).
 * - `supplier_scheme_claims`: the entries of one supplier and period sent as one claim; `recovered_amount` grows with each
 *   settlement, never past `amount`.
 * - `supplier_scheme_settlements`: what the supplier gave back on a claim, in part or whole: money into a cash or bank
 *   account (Dr the account / Cr scheme receivable) or goods into stock (a stock adjustment `found` brings them in at
 *   cost; Dr inventory adjustments / Cr scheme receivable). Append-only, each posted once (`supplier_scheme:settlement:<id>`).
 */

export const SUPPLIER_SCHEME_KINDS = ["free_goods", "rate"] as const;
export type SupplierSchemeKind = (typeof SUPPLIER_SCHEME_KINDS)[number];
export const SUPPLIER_SCHEME_STATUSES = ["active", "ended", "cancelled"] as const;
export type SupplierSchemeStatus = (typeof SUPPLIER_SCHEME_STATUSES)[number];
export const SUPPLIER_SCHEME_ENTRY_KINDS = ["accrual", "reversal"] as const;
export type SupplierSchemeEntryKind = (typeof SUPPLIER_SCHEME_ENTRY_KINDS)[number];
export const SUPPLIER_SCHEME_CLAIM_STATUSES = ["open", "partly_settled", "settled", "cancelled"] as const;
export type SupplierSchemeClaimStatus = (typeof SUPPLIER_SCHEME_CLAIM_STATUSES)[number];
export const SUPPLIER_SCHEME_SETTLEMENT_KINDS = ["money", "goods"] as const;
export type SupplierSchemeSettlementKind = (typeof SUPPLIER_SCHEME_SETTLEMENT_KINDS)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const supplierSchemes = table(
  "supplier_schemes",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    supplierId: idRef().notNull(),
    kind: text().$type<SupplierSchemeKind>().notNull(),
    /** `free_goods`: buy this many… */
    buyQty: qty(),
    /** …get this many free. */
    getQty: qty(),
    /** `rate`: percent off the price at the till. */
    ratePercent: rate(),
    supplierSharePercent: rate().notNull(),
    shopSharePercent: rate().notNull(),
    startsOn: date({ mode: "string" }).notNull(),
    endsOn: date({ mode: "string" }).notNull(),
    /** The offer the till applies (a `promotions` row the scheme owns). */
    promotionId: idRef(),
    status: text().$type<SupplierSchemeStatus>().notNull().default("active"),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("supplier_schemes_kind_check", oneOf(t.kind, SUPPLIER_SCHEME_KINDS)),
    check("supplier_schemes_status_check", oneOf(t.status, SUPPLIER_SCHEME_STATUSES)),
    check(
      "supplier_schemes_rule_check",
      sql`(${t.kind} = 'free_goods' and ${t.buyQty} > 0 and ${t.getQty} > 0 and ${t.ratePercent} is null) or (${t.kind} = 'rate' and ${t.ratePercent} > 0 and ${t.ratePercent} <= 100 and ${t.buyQty} is null and ${t.getQty} is null)`,
    ),
    check(
      "supplier_schemes_share_check",
      sql`${t.supplierSharePercent} >= 0 and ${t.shopSharePercent} >= 0 and ${t.supplierSharePercent} + ${t.shopSharePercent} = 100`,
    ),
    check("supplier_schemes_period_check", sql`${t.endsOn} >= ${t.startsOn}`),
    uniqueIndex("supplier_schemes_promotion_id_key").on(t.promotionId),
    index("supplier_schemes_supplier_idx").on(t.supplierId),
    foreignKey({ name: "supplier_schemes_supplier_id_fkey", columns: [t.supplierId], foreignColumns: [suppliers._id] }),
    foreignKey({ name: "supplier_schemes_promotion_id_fkey", columns: [t.promotionId], foreignColumns: [promotions._id] }),
  ],
);

export const supplierSchemeProducts = table(
  "supplier_scheme_products",
  {
    _id: idPk(),
    schemeId: idRef().notNull(),
    productId: idRef().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("supplier_scheme_products_key").on(t.schemeId, t.productId),
    index("supplier_scheme_products_product_idx").on(t.productId),
    foreignKey({ name: "supplier_scheme_products_scheme_id_fkey", columns: [t.schemeId], foreignColumns: [supplierSchemes._id] }),
    foreignKey({ name: "supplier_scheme_products_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const supplierSchemeClaims = table(
  "supplier_scheme_claims",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    supplierId: idRef().notNull(),
    fromDay: date({ mode: "string" }).notNull(),
    toDay: date({ mode: "string" }).notNull(),
    amount: money().notNull(),
    recoveredAmount: money().notNull().default(0),
    status: text().$type<SupplierSchemeClaimStatus>().notNull().default("open"),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    check("supplier_scheme_claims_status_check", oneOf(t.status, SUPPLIER_SCHEME_CLAIM_STATUSES)),
    check("supplier_scheme_claims_amount_check", sql`${t.amount} > 0 and ${t.recoveredAmount} >= 0 and ${t.recoveredAmount} <= ${t.amount}`),
    check("supplier_scheme_claims_period_check", sql`${t.toDay} >= ${t.fromDay}`),
    uniqueIndex("supplier_scheme_claims_number_key").on(t.number),
    uniqueIndex("supplier_scheme_claims_request_key").on(t.requestKey),
    index("supplier_scheme_claims_supplier_idx").on(t.supplierId),
    foreignKey({ name: "supplier_scheme_claims_supplier_id_fkey", columns: [t.supplierId], foreignColumns: [suppliers._id] }),
  ],
);

export const supplierSchemeEntries = table(
  "supplier_scheme_entries",
  {
    _id: idPk(),
    schemeId: idRef().notNull(),
    supplierId: idRef().notNull(),
    kind: text().$type<SupplierSchemeEntryKind>().notNull(),
    saleId: idRef().notNull(),
    saleNumber: varchar({ length: 40 }).notNull(),
    saleLineId: idRef().notNull(),
    saleReturnId: idRef(),
    saleReturnLineId: idRef(),
    productId: idRef().notNull(),
    locationId: idRef().notNull(),
    /** The business day of the sale or the return: what a claim's period reads. */
    day: date({ mode: "string" }).notNull(),
    /** The line's units (sold, or returned). */
    qty: qty().notNull(),
    /** The free units in them (0 for a rate). */
    freeQty: qty().notNull().default(0),
    /** What the customer was not charged for them (positive both ways). */
    givenValue: money().notNull(),
    /** The free units at cost (a rate: the discount). */
    costValue: money().notNull(),
    /** The supplier's part: above zero for an accrual, below for a reversal. */
    amount: money().notNull(),
    claimId: idRef(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("supplier_scheme_entries_kind_check", oneOf(t.kind, SUPPLIER_SCHEME_ENTRY_KINDS)),
    check(
      "supplier_scheme_entries_amount_check",
      sql`(${t.kind} = 'accrual' and ${t.amount} > 0 and ${t.saleReturnLineId} is null) or (${t.kind} = 'reversal' and ${t.amount} < 0)`,
    ),
    check("supplier_scheme_entries_qty_check", sql`${t.qty} > 0 and ${t.freeQty} >= 0 and ${t.givenValue} >= 0 and ${t.costValue} >= 0`),
    uniqueIndex("supplier_scheme_entries_accrual_key").on(t.saleLineId, t.schemeId).where(sql`${t.kind} = 'accrual'`),
    uniqueIndex("supplier_scheme_entries_reversal_key").on(t.saleReturnLineId, t.schemeId).where(sql`${t.kind} = 'reversal' and ${t.saleReturnLineId} is not null`),
    // A void takes back what the returns left, once per line.
    uniqueIndex("supplier_scheme_entries_void_key").on(t.saleLineId, t.schemeId).where(sql`${t.kind} = 'reversal' and ${t.saleReturnLineId} is null`),
    index("supplier_scheme_entries_unclaimed_idx").on(t.supplierId, t.day).where(sql`${t.claimId} is null`),
    index("supplier_scheme_entries_scheme_idx").on(t.schemeId),
    index("supplier_scheme_entries_claim_idx").on(t.claimId),
    index("supplier_scheme_entries_sale_idx").on(t.saleId),
    foreignKey({ name: "supplier_scheme_entries_scheme_id_fkey", columns: [t.schemeId], foreignColumns: [supplierSchemes._id] }),
    foreignKey({ name: "supplier_scheme_entries_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "supplier_scheme_entries_claim_id_fkey", columns: [t.claimId], foreignColumns: [supplierSchemeClaims._id] }),
  ],
);

export const supplierSchemeSettlements = table(
  "supplier_scheme_settlements",
  {
    _id: idPk(),
    claimId: idRef().notNull(),
    supplierId: idRef().notNull(),
    kind: text().$type<SupplierSchemeSettlementKind>().notNull(),
    amount: money().notNull(),
    /** `money`: the cash or bank account it came into, and that account's branch. */
    accountId: idRef(),
    accountLocationId: idRef(),
    method: varchar({ length: 30 }),
    reference: varchar({ length: 120 }),
    /** `goods`: what came in, how many, where, and the stock adjustment that brought them in. */
    productId: idRef(),
    variantId: idRef(),
    qty: qty(),
    locationId: idRef(),
    adjustmentId: idRef(),
    at: at().notNull(),
    note: varchar({ length: 500 }),
    byUserId: idRef(),
    byName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("supplier_scheme_settlements_kind_check", oneOf(t.kind, SUPPLIER_SCHEME_SETTLEMENT_KINDS)),
    check(
      "supplier_scheme_settlements_shape_check",
      sql`${t.amount} > 0 and ((${t.kind} = 'money' and ${t.accountId} is not null) or (${t.kind} = 'goods' and ${t.productId} is not null and ${t.qty} > 0 and ${t.locationId} is not null))`,
    ),
    uniqueIndex("supplier_scheme_settlements_request_key").on(t.requestKey),
    index("supplier_scheme_settlements_claim_idx").on(t.claimId),
    foreignKey({ name: "supplier_scheme_settlements_claim_id_fkey", columns: [t.claimId], foreignColumns: [supplierSchemeClaims._id] }),
  ],
);
