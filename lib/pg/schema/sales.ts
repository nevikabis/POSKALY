import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  smallint,
  text,
  uniqueIndex,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { MoneyMethod, PostedStatus } from "../../accounting/money-methods";
import type { GiftCardIssuePurpose, GiftCardSource } from "../../gift-cards/gift-card-issue";
import type { GiftCardStatus } from "../../gift-cards/gift-card-rules";
import type { GiftCardTransactionKind } from "../../gift-cards/gift-card-store";
import type { LoyaltyTransactionKind } from "../../loyalty/loyalty-store";
import type { ProductKind } from "../../products/product-kinds";
import type { WriteOffKind } from "../../receivables/receipt-records";
import type { ComboPriceMode } from "../../sales/combo-pricing";
import type { KioskHandoverMode, KioskKind, KioskOrderStatus } from "../../kiosk/contracts";
import type {
  QuotationDiscount,
  QuotationEventEntry,
  QuotationLineCombo,
  QuotationLineDiscount,
  QuotationLineTaxGroup,
  QuotationPriceSource,
  QuotationStatus,
  QuotationTaxExemption,
} from "../../sales/quotations/quotation-types";
import type {
  CashEventKind,
  ExchangeSettlementKind,
  RefundMethod,
  RegisterSessionStatus,
  ReturnCondition,
  SaleChannel,
  SaleDueKind,
  SalePaymentStatus,
  SaleStatus,
  TenderPhase,
} from "../../sales/sale-types";
import type { TenderKind } from "../../settings/sections/tenders";
import { at, cost, idPk, idRef, money, qty, rate, table, timestamps } from "../columns";
import { packCheck, packColumns } from "../pack-columns";
import { ledgerAccounts, openingDues } from "./accounting";
import { locations, products, productVariants, registers } from "./catalog";
import { users } from "./identity";
import { customers, storeCreditTransactions } from "./parties";

/**
 * The sales domain's tables: what the till and the back office sell, take
 * back and collect, and the drawers, gift cards and points that go with it.
 *
 * Mongo model → table (embedded arrays and sub-documents in brackets):
 * - Sale (models/sale.model.ts) → `sales`
 *   [combos sold on it (posify's own, docs/COMBO_PLAN.md) → `sale_combos`,
 *   which their parts' lines name;
 *   lines → `sale_lines`; a line's `unit` → its `unit_*` columns; its `tax`
 *   → `tax_rate`, `taxable`, `tax`, and `tax.components` → `sale_line_taxes`;
 *   its `batches` → `sale_line_batches`; its `lineDiscount` and `giftCard` →
 *   JSONB. tenders → `sale_tenders` (`meta`, `settlement` JSONB).
 *   discountMeta, taxExemption, rounding, approvals, oversoldLines → JSONB.]
 * - (posify's own, no Mongo model) quotations → `quotations`, their lines →
 *   `quotation_lines` (docs/QUOTATION_PLAN.md §4.2); a sale made from one
 *   names it in `sales.quotation_id`.
 * - SaleReturn (models/sale-return.model.ts) → `sale_returns`
 *   [lines → `sale_return_lines`, their `batches` → `sale_return_line_batches`;
 *   refund → its `refund_*` columns, `refund.balances` →
 *   `sale_return_balance_refunds`; exchangeSettlements →
 *   `sale_return_exchange_settlements`; approval → JSONB.]
 * - RegisterSession (models/register-session.model.ts) → `register_sessions`
 *   [cashEvents → `register_cash_events` (their `approval` JSONB); closing →
 *   `register_session_closings`, one row per closed session (its
 *   `expected`/`counted`/`variance` tender maps, `cashCount` and `byCashier`
 *   JSONB); openingCount → JSONB.]
 * - GiftCard (models/gift-card.model.ts) → `gift_cards`
 * - GiftCardTransaction (models/gift-card-transaction.model.ts) → `gift_card_transactions`
 * - LoyaltyTransaction (models/loyalty-transaction.model.ts) → `loyalty_transactions` [basisLines → JSONB]
 * - CustomerReceipt (models/customer-receipt.model.ts) → `customer_receipts`
 *   [allocations → `customer_receipt_allocations`; refunds →
 *   `customer_advance_refunds`; allocationKeys → `text[]`; the actors
 *   (createdBy, reversedBy, an allocation's or refund's `by`) → `*_user_id`
 *   and `*_name` columns.]
 * - CustomerWriteOff (models/customer-write-off.model.ts) → `customer_write_offs`
 *   [lines → `customer_write_off_lines`; actors as on the receipt.]
 *
 * How the documents were taken apart (docs/POSTGRESQL_MIGRATION.md §4.2):
 * - An array a report, a filter or an idempotency guard reads is a child
 *   table, its rows cascading with the parent's. A child keeps the Mongo
 *   sub-document's `_id` where it had one (a sale line's id is what a return
 *   line, a gift card and a loyalty row point at) and gets a new id where it
 *   had none. `position` is the element's index in the Mongo array, from 0:
 *   lines, tenders and tax components are read in order (a receipt prints
 *   them so; compound taxes apply in it), so read a child `ORDER BY position`.
 * - A sub-document that is always there is spread into prefixed columns, so
 *   its required fields stay NOT NULL (`unit_*`, `refund_*`); `register_
 *   session_closings` is the same for the optional closing.
 * - What is only ever shown with its row is JSONB, null when Mongo had none.
 *   JSON has no dates or ObjectIds: in it a date is an ISO 8601 string and an
 *   id is its 24-character string, and the `$type`s below say so.
 * - Every Mongo index is here, with its partial filter as `WHERE`
 *   (`$type: "objectId"` / `$exists` → `IS NOT NULL`). An index on an array
 *   field is on the child table; one that paired an array field with a parent
 *   field (`lines.productId` + `soldAt`) is on the child's column alone.
 *   A newest-first column is `.desc().nullsFirst()`: that is the order a
 *   plain `ORDER BY x DESC` reads, and Drizzle's bare `.desc()` writes
 *   `DESC NULLS LAST`, which such a query cannot use (it sorts instead).
 * - `enum`s are CHECK constraints, and so are the `min`s that guard money and
 *   quantities. Mongo's `maxlength` is the `varchar` length.
 *
 * Kinds of number (lib/pg/columns.ts, D11): money `numeric(19,4)`,
 * quantities `numeric(20,6)`, tax rates `numeric(9,4)`, per-unit amounts
 * `cost()` (`numeric(21,6)`: an inclusive sale stores its net unit price
 * rounded to six places, `round6` in lib/tax/sale-totals.ts, and unit costs
 * keep six, `COST_PLACES`), and one kept here: {@link exactNumber} for
 * loyalty's ratios, which have no fixed scale.
 *
 * Foreign keys are `.references()`, inside the domain and out of it (T3.7
 * wired the second kind, named `<table>_<column>_fkey`), all NO ACTION but a
 * child's key to its parent. They block no delete the Mongo services allow:
 * a branch, till, customer, supplier or staff account is refused while any
 * record names it (lib/locations/references.ts and
 * lib/access/staff-records.ts count every Mongo path with that `ref`), a
 * product or variant while a sale or return line names it
 * (lib/products/product-references.ts), and ledger accounts, opening dues
 * and store credit rows are never deleted. Three line columns have none, as
 * they say: a unit, a tax group and a tax rate can be deleted under the
 * sales that name them.
 *
 * What Mongoose did that a table does not, left to the services (Wave 4) or
 * to the database:
 * - Append-only rows (the `pre` hooks of GiftCardTransaction and
 *   LoyaltyTransaction): triggers refuse every UPDATE and DELETE
 *   (lib/pg/migrations, the append-only migration). The one UPDATE they let
 *   through is a customer merge's (lib/customers/customer-merge.ts): one that
 *   changes the customer id (`customer_id`, `store_credit_customer_id`) and
 *   nothing else.
 * - "At least one line" (Sale, SaleReturn, CustomerWriteOff), loyalty points
 *   being whole and not 0 with Mongoose's message, `trim` / `uppercase` /
 *   `lowercase`, and `immutable` fields (a gift card's number, code, value and
 *   issue; every field of a transaction row): the service, as before.
 * - `select: false` (a gift card's `code`, `pinHash` and PIN lock fields):
 *   a query names the columns it reads and leaves those out unless it needs
 *   them.
 */

// ---------------------------------------------------------------------------
// Helpers

/**
 * A number with no fixed scale, stored as written: loyalty's points per unit
 * (six significant digits, lib/loyalty/loyalty.ts), its value per point (any
 * the owner types, at least 0.0001) and a balance snapshot that is never
 * validated. A JavaScript number written to it reads back unchanged.
 */
function exactNumber() {
  return numeric({ mode: "number" });
}

/**
 * `values` checked against `T` at compile time: every value of `T` and
 * nothing else. A value added to the type in lib/ or models/ fails the
 * typecheck here until its CHECK constraint lists it too. (The lists are
 * written out because schema files load without the app's `@/` imports.)
 */
function allOf<T extends string>() {
  return <const V extends readonly T[]>(
    values: V & ([Exclude<T, V[number]>] extends [never] ? unknown : { missing: Exclude<T, V[number]> }),
  ): V => values;
}

/** `column IN (…)`, the values inlined (constants of this file, never input). NULL passes, as it should for an optional column. */
function oneOf(column: SQLWrapper, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

/** Each column `>= 0` (Mongoose's `min: 0`); a NULL one passes. */
function notNegative(...columns: SQLWrapper[]): SQL {
  return sql.join(
    columns.map((column) => sql`${column} >= 0`),
    sql` and `,
  );
}

const SALE_CHANNELS = allOf<SaleChannel>()(["pos", "backoffice"]);
const SALE_STATUSES = allOf<SaleStatus>()(["completed", "voided", "partially_returned", "returned"]);
const SALE_PAYMENT_STATUSES = allOf<SalePaymentStatus>()(["paid", "partially_paid", "unpaid"]);
const SALE_DUE_KINDS = allOf<SaleDueKind>()(["deposit", "credit"]);
const TENDER_PHASES = allOf<TenderPhase>()(["sale", "balance"]);
const TENDER_KINDS = allOf<TenderKind>()(["cash", "card", "bkash", "nagad", "bank", "manual", "store_credit", "loyalty", "gift_card", "trade_in", "installment", "room_charge", "catering_advance", "credit"]);
const PRODUCT_KINDS = allOf<ProductKind>()(["stock", "service", "gift_card", "combo", "digital"]);
const COMBO_PRICE_MODES = allOf<ComboPriceMode>()(["fixed", "percent_off"]);
const QUOTATION_STATUSES = allOf<QuotationStatus>()(["draft", "sent", "accepted", "declined", "converted", "cancelled"]);
const QUOTATION_PRICE_SOURCES = allOf<QuotationPriceSource>()(["catalogue", "group", "typed"]);
/** A quotation holds no gift card (P13): those are sold at the POS only. */
const QUOTATION_LINE_KINDS = allOf<Exclude<ProductKind, "gift_card">>()(["stock", "service", "combo", "digital"]);
const REFUND_METHODS = allOf<RefundMethod>()(["cash", "card", "bank", "manual", "store_credit", "exchange"]);
const RETURN_CONDITIONS = allOf<ReturnCondition>()(["sellable", "damaged"]);
const BALANCE_REFUND_METHODS = allOf<BalanceRefundMethod>()(["store_credit", "gift_card", "loyalty"]);
const EXCHANGE_SETTLEMENT_KINDS = allOf<ExchangeSettlementKind>()(["store_credit", "cash"]);
const CASH_EVENT_KINDS = allOf<CashEventKind>()(["in", "out", "refund", "no_sale"]);
const REGISTER_SESSION_STATUSES = allOf<RegisterSessionStatus>()(["open", "closed"]);
const GIFT_CARD_STATUSES = allOf<GiftCardStatus>()(["active", "redeemed", "void", "expired", "blocked"]);
const GIFT_CARD_SOURCES = allOf<GiftCardSource>()(["sale", "backoffice", "import"]);
const GIFT_CARD_ISSUE_PURPOSES = allOf<GiftCardIssuePurpose>()(["promotion", "compensation", "other"]);
const GIFT_CARD_TRANSACTION_KINDS = allOf<GiftCardTransactionKind>()(["issue", "reload", "redeem", "refund", "void", "expire"]);
const LOYALTY_TRANSACTION_KINDS = allOf<LoyaltyTransactionKind>()(["earn", "redeem", "reverse", "adjust", "expire"]);
const KIOSK_KINDS = allOf<KioskKind>()(["order", "board"]);
const KIOSK_ORDER_STATUSES = allOf<KioskOrderStatus>()(["placed", "paid", "ready", "handed_over", "cancelled", "expired"]);
const KIOSK_HANDOVER_MODES = allOf<KioskHandoverMode>()(["at_payment", "separate"]);
const LOYALTY_REVERSES = allOf<"earn" | "redeem">()(["earn", "redeem"]);
const RECEIPT_CHANNELS = allOf<"backoffice" | "pos">()(["backoffice", "pos"]);
const MONEY_METHODS = allOf<MoneyMethod>()(["cash", "card", "bank", "manual"]);
const POSTED_STATUSES = allOf<PostedStatus>()(["posted", "reversed"]);
const WRITE_OFF_KINDS = allOf<WriteOffKind>()(["settlement", "bad_debt"]);

// ---------------------------------------------------------------------------
// JSONB shapes: the Mongo sub-documents as JSON keeps them (ids and dates as strings)

type BalanceRefundMethod = "store_credit" | "gift_card" | "loyalty";

/** models/manager-approval-schema.ts: who approved a till action, what it covered, when. */
type ManagerApprovalJson = { by: string; byName: string; actions: string[]; at: string };

/**
 * CRM Phase 5: a coupon is a sale-level discount, told apart by
 * `source: "coupon"` with the coupon and the code typed (no column of its own).
 */
type SaleDiscountMetaJson = {
  type: "percent" | "amount";
  value: number;
  reason?: string;
  note?: string;
  source?: "coupon";
  couponId?: string;
  code?: string;
};

type SaleTaxExemptionJson = { reason: string; reference?: string; source: "manual" | "customer"; by?: string; at: string };

/** `adjustment` is positive when the customer paid more than the exact total. */
type SaleRoundingJson = { increment: number; mode: "nearest" | "up" | "down"; adjustment: number };

type SaleOversoldLineJson = { productId: string; variantId: string | null; name?: string; requested: number; available: number };

/**
 * `value` is a percent, or (an inclusive sale) a net amount at six places; `amount` is what came off.
 * On a combo's part (docs/COMBO_PLAN.md §4.2) it is the part's share of the combo's saving, `source`
 * "combo", and `extra` the part's share of a discount given on top of the combo's price. An
 * automatic offer's (CRM P41) is `source` "promotion" with the offer's id and receipt label.
 */
type SaleLineDiscountJson = {
  type: "percent" | "amount";
  value: number;
  amount: number;
  source?: "combo" | "promotion";
  extra?: number;
  promotionId?: string;
  label?: string;
};

/** L1: a gift card line's card; lib/gift-cards fills `cards` once the sale commits (never the codes). */
type SaleLineGiftCardJson = {
  reloadCardId?: string | null;
  recipientEmail?: string;
  cards?: Array<{ giftCardId: string; number: string; last4: string; amount: number }>;
};

/** So many of one note or coin (lib/pos/denominations.ts). */
type CashCountLineJson = { value: number; qty: number };

/** Every tender kind present, 0 when none was taken. */
type TenderTotalsJson = Record<TenderKind, number>;

type CashierTotalsJson = { cashierId: string; salesCount: number; grossSales: number; cashTaken: number; cashIn: number; cashOut: number };

/** earn: each earning line's part of `basis`; `points` before the tier multiplier, not rounded. */
type LoyaltyBasisLineJson = { saleLineId: string; basis: number; percent?: number; points?: number };

// ---------------------------------------------------------------------------
// Sales

/**
 * A sale, rung up at a till (`channel = 'pos'`) or typed in the back office.
 * `subtotal − discount + tax (± rounding) = total`; tenders plus `due` make
 * the total. `client_request_id` is the till's idempotency key.
 */
export const sales = table(
  "sales",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    channel: text().$type<SaleChannel>().notNull().default("pos"),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "sales_location_id_fkey" }),
    registerId: idRef().references((): AnyPgColumn => registers._id, { name: "sales_register_id_fkey" }),
    registerSessionId: idRef().references(() => registerSessions._id),
    /** The operator who took the sale (the switched-in cashier). */
    cashierId: idRef().notNull().references((): AnyPgColumn => users.id, { name: "sales_cashier_id_fkey" }),
    salespersonId: idRef().references((): AnyPgColumn => users.id, { name: "sales_salesperson_id_fkey" }),
    /** Null for a walk-in. */
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "sales_customer_id_fkey" }),
    customerName: varchar({ length: 200 }),
    /** G2: the customer's tax ID as it stood at the sale, printed on its invoice. */
    customerTaxId: varchar({ length: 50 }),
    currency: varchar({ length: 3 }).notNull(),
    subtotal: money().notNull(),
    discount: money().notNull().default(0),
    discountMeta: jsonb().$type<SaleDiscountMetaJson>(),
    tax: money().notNull().default(0),
    pricesIncludeTax: boolean().notNull().default(false),
    taxExemption: jsonb().$type<SaleTaxExemptionJson>(),
    rounding: jsonb().$type<SaleRoundingJson>(),
    total: money().notNull(),
    paidAmount: money().notNull().default(0),
    due: money().notNull().default(0),
    dueKind: text().$type<SaleDueKind>(),
    paymentStatus: text().$type<SalePaymentStatus>().notNull().default("paid"),
    paidAt: at(),
    status: text().$type<SaleStatus>().notNull().default("completed"),
    voidedAt: at(),
    voidedBy: idRef().references((): AnyPgColumn => users.id, { name: "sales_voided_by_fkey" }),
    voidReason: varchar({ length: 500 }),
    approvals: jsonb().$type<ManagerApprovalJson[]>(),
    returnedTotal: money().notNull().default(0),
    /** None written off is NULL, as Mongo left the field out. */
    writtenOffAmount: money(),
    note: varchar({ length: 2000 }),
    clientRequestId: varchar({ length: 64 }),
    /** The customer kiosk order this otherwise ordinary POS sale settles. */
    kioskOrderId: idRef().references((): AnyPgColumn => kioskOrders._id, { name: "sales_kiosk_order_id_fkey" }),
    localReceiptNumber: varchar({ length: 32 }),
    soldAt: at().notNull(),
    syncedAt: at(),
    oversoldLines: jsonb().$type<SaleOversoldLineJson[]>(),
    stockKey: varchar({ length: 120 }),
    enteredBy: idRef().references((): AnyPgColumn => users.id, { name: "sales_entered_by_fkey" }),
    /** The quotation this sale was made from (docs/QUOTATION_PLAN.md §4.4); the quotation names the sale back. */
    quotationId: idRef().references((): AnyPgColumn => quotations._id, { name: "sales_quotation_id_fkey" }),
    /**
     * The order (sale draft) this sale completed: a restaurant tab paid at the
     * till. Null for a sale rung up directly. One sale per draft, so a retried
     * payment finds the first sale instead of writing a second.
     */
    draftId: idRef().references((): AnyPgColumn => saleDrafts._id, { name: "sales_draft_id_fkey" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("sales_number_key").on(t.number),
    index("sales_quotation_idx").on(t.quotationId).where(sql`${t.quotationId} is not null`),
    uniqueIndex("sales_client_request_id_key").on(t.clientRequestId).where(sql`${t.clientRequestId} is not null`),
    uniqueIndex("sales_kiosk_order_id_key").on(t.kioskOrderId).where(sql`${t.kioskOrderId} is not null`),
    uniqueIndex("sales_draft_id_key").on(t.draftId).where(sql`${t.draftId} is not null`),
    index("sales_local_receipt_number_idx").on(t.localReceiptNumber).where(sql`${t.localReceiptNumber} is not null`),
    index("sales_location_sold_at_idx").on(t.locationId, t.soldAt.desc().nullsFirst()),
    index("sales_register_sold_at_idx").on(t.registerId, t.soldAt.desc().nullsFirst()),
    index("sales_cashier_sold_at_idx").on(t.cashierId, t.soldAt.desc().nullsFirst()),
    index("sales_salesperson_sold_at_idx").on(t.salespersonId, t.soldAt.desc().nullsFirst()).where(sql`${t.salespersonId} is not null`),
    index("sales_customer_sold_at_idx").on(t.customerId, t.soldAt.desc().nullsFirst()).where(sql`${t.customerId} is not null`),
    index("sales_register_session_idx").on(t.registerSessionId).where(sql`${t.registerSessionId} is not null`),
    // Sales still owed: the till's "collect balance" and the customer dues.
    index("sales_due_customer_idx").on(t.due, t.customerId).where(sql`${t.due} > 0`),
    index("sales_status_sold_at_idx").on(t.status, t.soldAt.desc().nullsFirst()),
    check("sales_channel_check", oneOf(t.channel, SALE_CHANNELS)),
    check("sales_due_kind_check", oneOf(t.dueKind, SALE_DUE_KINDS)),
    check("sales_payment_status_check", oneOf(t.paymentStatus, SALE_PAYMENT_STATUSES)),
    check("sales_status_check", oneOf(t.status, SALE_STATUSES)),
    check(
      "sales_amounts_check",
      notNegative(t.subtotal, t.discount, t.tax, t.total, t.paidAmount, t.due, t.returnedTotal, t.writtenOffAmount),
    ),
  ],
);

/** A paired public device at one branch: it accepts orders or displays the collection board. */
export const kiosks = table(
  "kiosks",
  {
    _id: idPk(),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "kiosks_location_id_fkey" }),
    name: text().notNull(),
    kind: text().$type<KioskKind>().notNull().default("order"),
    /** SHA-256 of the long-lived device token; unpaired devices have none. */
    tokenHash: varchar({ length: 64 }),
    /** SHA-256 of a short-lived, single-use pairing code. */
    pairingCodeHash: varchar({ length: 64 }),
    pairingExpiresAt: at(),
    /** An empty list exposes every eligible category at this kiosk. */
    categoryIds: text().array().notNull().default([]),
    defaultLocale: varchar({ length: 16 }).notNull(),
    active: boolean().notNull().default(true),
    pairedAt: at(),
    lastSeenAt: at(),
    revokedAt: at(),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "kiosks_created_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    check("kiosks_kind_check", oneOf(t.kind, KIOSK_KINDS)),
    uniqueIndex("kiosks_token_hash_key").on(t.tokenHash).where(sql`${t.tokenHash} is not null`),
    index("kiosks_pairing_code_hash_idx").on(t.pairingCodeHash).where(sql`${t.pairingCodeHash} is not null`),
    index("kiosks_location_id_active_name_idx").on(t.locationId, t.active, t.name),
  ],
);

/** A customer request made on a kiosk; it becomes a sale only when a till settles it. */
export const kioskOrders = table(
  "kiosk_orders",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    ticket: varchar({ length: 32 }).notNull(),
    /** Store-local ISO date at placement, retained independently of later timezone changes. */
    businessDate: varchar({ length: 10 }).notNull(),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "kiosk_orders_location_id_fkey" }),
    kioskId: idRef().notNull().references(() => kiosks._id, { name: "kiosk_orders_kiosk_id_fkey" }),
    status: text().$type<KioskOrderStatus>().notNull().default("placed"),
    customerName: varchar({ length: 40 }),
    currency: varchar({ length: 3 }).notNull(),
    /** Informational quote at placement; the till calculates the actual sale again. */
    estimatedTotal: money().notNull(),
    placedAt: at().notNull(),
    expiresAt: at().notNull(),
    payableUntil: at().notNull(),
    /** The handover rule as it stood at placement. */
    handoverMode: text().$type<KioskHandoverMode>().notNull(),
    claimedBy: idRef().references((): AnyPgColumn => users.id, { name: "kiosk_orders_claimed_by_fkey" }),
    claimedRegisterId: idRef().references((): AnyPgColumn => registers._id, { name: "kiosk_orders_claimed_register_id_fkey" }),
    claimedSessionId: varchar({ length: 64 }),
    claimTokenHash: varchar({ length: 64 }),
    claimedAt: at(),
    claimExpiresAt: at(),
    saleId: idRef().references((): AnyPgColumn => sales._id, { name: "kiosk_orders_sale_id_fkey" }),
    paidAt: at(),
    readyAt: at(),
    handedOverAt: at(),
    handedOverBy: idRef().references((): AnyPgColumn => users.id, { name: "kiosk_orders_handed_over_by_fkey" }),
    cancelledAt: at(),
    cancelledBy: idRef().references((): AnyPgColumn => users.id, { name: "kiosk_orders_cancelled_by_fkey" }),
    cancelReason: varchar({ length: 500 }),
    clientRequestId: varchar({ length: 64 }).notNull(),
    /** SHA-256 of the canonical accepted public submit payload. */
    requestPayloadHash: varchar({ length: 64 }).notNull(),
    ...timestamps(),
  },
  (t) => [
    check("kiosk_orders_status_check", oneOf(t.status, KIOSK_ORDER_STATUSES)),
    check("kiosk_orders_handover_mode_check", oneOf(t.handoverMode, KIOSK_HANDOVER_MODES)),
    check("kiosk_orders_estimated_total_check", notNegative(t.estimatedTotal)),
    uniqueIndex("kiosk_orders_number_key").on(t.number),
    uniqueIndex("kiosk_orders_location_business_date_ticket_key").on(t.locationId, t.businessDate, t.ticket),
    uniqueIndex("kiosk_orders_kiosk_client_request_id_key").on(t.kioskId, t.clientRequestId),
    uniqueIndex("kiosk_orders_sale_id_key").on(t.saleId).where(sql`${t.saleId} is not null`),
    index("kiosk_orders_location_status_placed_at_idx").on(t.locationId, t.status, t.placedAt),
    index("kiosk_orders_kiosk_status_idx").on(t.kioskId, t.status),
    index("kiosk_orders_expires_at_placed_idx").on(t.expiresAt).where(sql`${t.status} = 'placed'`),
  ],
);

/** The immutable customer-request snapshot for one kiosk order. */
export const kioskOrderLines = table(
  "kiosk_order_lines",
  {
    _id: idPk(),
    orderId: idRef().notNull().references(() => kioskOrders._id, { name: "kiosk_order_lines_order_id_fkey", onDelete: "cascade" }),
    position: integer().notNull(),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "kiosk_order_lines_product_id_fkey" }),
    variantId: idRef().references(() => productVariants._id, { name: "kiosk_order_lines_variant_id_fkey" }),
    name: varchar({ length: 500 }).notNull(),
    variantLabel: varchar({ length: 500 }),
    qty: qty().notNull(),
    unitPrice: cost().notNull(),
    lineTotal: money().notNull(),
  },
  (t) => [
    uniqueIndex("kiosk_order_lines_order_position_key").on(t.orderId, t.position),
    index("kiosk_order_lines_product_id_idx").on(t.productId),
    index("kiosk_order_lines_variant_id_idx").on(t.variantId).where(sql`${t.variantId} is not null`),
    check("kiosk_order_lines_qty_check", sql`${t.qty} > 0 and ${t.qty} = trunc(${t.qty}) and ${t.qty} <= 99`),
    check("kiosk_order_lines_amounts_check", notNegative(t.unitPrice, t.lineTotal)),
  ],
);

/**
 * A combo sold on a sale (docs/COMBO_PLAN.md §4.2): what the customer took
 * and the price they took it at, as sold. Its parts are ordinary
 * `sale_lines` naming it (`combo_id`), each at its share of the price: the
 * stock, cost, tax and points are the parts'. A combo is returned whole
 * (D2), `returned_qty` combos at a time.
 */
export const saleCombos = table(
  "sale_combos",
  {
    _id: idPk(),
    saleId: idRef()
      .notNull()
      .references(() => sales._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "sale_combos_product_id_fkey" }),
    name: varchar({ length: 500 }).notNull(),
    sku: varchar({ length: 200 }),
    barcode: varchar({ length: 200 }),
    /** Whole combos. */
    qty: qty().notNull(),
    /** One combo's price as it was taken. */
    unitPrice: cost().notNull(),
    /** The parts bought separately, for the whole quantity. */
    listTotal: money().notNull(),
    priceMode: text().$type<ComboPriceMode>().notNull(),
    /** `percent_off` only. */
    percentOff: rate(),
    /** A discount given on top of the combo's price (`pos.combo_discount`), for the whole quantity. */
    extraDiscount: money().notNull().default(0),
    /** Whole combos taken back so far. */
    returnedQty: qty().notNull().default(0),
  },
  (t) => [
    uniqueIndex("sale_combos_sale_position_key").on(t.saleId, t.position),
    index("sale_combos_product_idx").on(t.productId),
    check("sale_combos_price_mode_check", oneOf(t.priceMode, COMBO_PRICE_MODES)),
    check(
      "sale_combos_qty_check",
      sql`${t.qty} > 0 and ${t.qty} = trunc(${t.qty}) and ${t.returnedQty} = trunc(${t.returnedQty}) and ${t.returnedQty} <= ${t.qty}`,
    ),
    check("sale_combos_amounts_check", notNegative(t.unitPrice, t.listTotal, t.percentOff, t.extraDiscount, t.returnedQty)),
  ],
);

/**
 * A sale's line, a snapshot of what was sold (name, unit, price, cost, tax):
 * the catalogue moves on, the sale does not. `_id` is the Mongo line's.
 */
export const saleLines = table(
  "sale_lines",
  {
    _id: idPk(),
    saleId: idRef()
      .notNull()
      .references(() => sales._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "sale_lines_product_id_fkey" }),
    /** Null for a product without variants. */
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "sale_lines_variant_id_fkey" }),
    kind: text().$type<ProductKind>().notNull().default("stock"),
    name: varchar({ length: 500 }).notNull(),
    productName: varchar({ length: 300 }).notNull(),
    variantName: varchar({ length: 200 }),
    sku: varchar({ length: 200 }),
    barcode: varchar({ length: 200 }),
    image: varchar({ length: 2048 }),
    // No FK: deleteUnit (lib/catalog/units.ts) asks only products, so a unit
    // that past sales name can still be deleted; the line keeps its unit_* snapshot.
    unitId: idRef(),
    unitName: text().notNull(),
    unitSymbol: text().notNull(),
    unitDecimals: smallint().notNull(),
    qty: qty().notNull(),
    /** BT port wave 1 (grocery weights): weighed with its container: the gross read, the tare taken off, where the tare came from. `qty` stays the net. All three or none. */
    grossQty: qty(),
    tareQty: qty(),
    tareSource: text().$type<"label" | "product" | "manual" | "scale">(),
    /** Per unit, net of tax for an inclusive sale. */
    unitPrice: cost().notNull(),
    /** What one unit cost when it left. NULL is unknown, never 0. */
    unitCost: cost(),
    lineDiscount: jsonb().$type<SaleLineDiscountJson>(),
    /** The line's share of the sale-wide discount. */
    saleDiscount: money().notNull().default(0),
    /** `unit_price × qty − line discount`, before the sale discount and tax. */
    amount: money().notNull(),
    /** The line's `tax` sub-document: its effective rate (percent, after compounding), base and tax; all three NULL when it had none. */
    taxRate: rate(),
    taxable: money(),
    tax: money(),
    // No FK: deleteTaxGroup (lib/tax/tax-admin.ts) does not ask sales, so a
    // group that past sales name can still be deleted; the line keeps its tax.
    taxGroupId: idRef(),
    /** How the group's sales were reported when sold (G8: standard, zero_rated, exempt, out_of_scope); null with no group. */
    taxTreatment: text(),
    note: varchar({ length: 1000 }),
    /** Units taken back so far. */
    returnedQty: qty().notNull().default(0),
    /** This line left its branch's level below zero. */
    oversold: boolean().notNull().default(false),
    giftCard: jsonb().$type<SaleLineGiftCardJson>(),
    /**
     * The combo this line is a part of; null for a line sold on its own. A
     * part's `kind` is its own product's (goods or a service), never `combo`.
     */
    comboId: idRef().references((): AnyPgColumn => saleCombos._id),
    /** Units of this part in one combo: `qty` is this × the combo's qty. Null off a combo. */
    comboQtyEach: qty(),
    /** A restaurant line's modifier options, as sold; null with none. Their price is in `unit_price`. */
    modifiers: jsonb().$type<SaleLineModifierJson[]>(),
    /**
     * The order's line (`sale_draft_lines`) this line sold, set when the sale
     * completes an order (a combo's parts name the combo's line); null
     * otherwise. A kitchen ticket item's sales follow it.
     */
    draftLineId: idRef().references((): AnyPgColumn => saleDraftLines._id, { name: "sale_lines_draft_line_id_fkey" }),
    /** Posmic CG-37 (D-490): entered in a pack (a carton of 24); the quantity and per-unit amounts stay the base unit's. */
    ...packColumns(),
    /**
     * Who did the service (a walk-in salon sale's stylist, or an appointment's person handed to the till): an employee
     * (`employees._id`); null on any other line. No FK, as `unit_id`: a person removed later keeps past sales.
     */
    providerEmployeeId: idRef(),
  },
  (t) => [
    packCheck("sale_lines_pack_check", t),
    uniqueIndex("sale_lines_sale_position_key").on(t.saleId, t.position),
    // Mongo's { "lines.productId": 1, soldAt: -1 }: the date is the sale's.
    index("sale_lines_product_idx").on(t.productId),
    // A stylist's lines (Sales by service provider, the service commission).
    index("sale_lines_provider_idx").on(t.providerEmployeeId).where(sql`${t.providerEmployeeId} is not null`),
    index("sale_lines_combo_idx").on(t.comboId).where(sql`${t.comboId} is not null`),
    // An order line's sales, and the foreign key's check when an open order's lines are replaced.
    index("sale_lines_draft_line_idx").on(t.draftLineId).where(sql`${t.draftLineId} is not null`),
    check("sale_lines_combo_check", sql`(${t.comboId} is null) = (${t.comboQtyEach} is null) and (${t.comboQtyEach} is null or ${t.comboQtyEach} > 0)`),
    check("sale_lines_kind_check", oneOf(t.kind, PRODUCT_KINDS)),
    check("sale_lines_unit_decimals_check", sql`${t.unitDecimals} between 0 and 6`),
    check("sale_lines_tax_check", sql`(${t.taxRate} is null) = (${t.taxable} is null) and (${t.taxable} is null) = (${t.tax} is null)`),
    check("sale_lines_amounts_check", notNegative(t.unitPrice, t.unitCost, t.saleDiscount, t.amount, t.returnedQty)),
  ],
);

/** One rate of a sale line's tax (`lines.tax.components`), in the order they apply. */
export const saleLineTaxes = table(
  "sale_line_taxes",
  {
    _id: idPk(),
    saleLineId: idRef()
      .notNull()
      .references(() => saleLines._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    // No FK: deleteTaxRate (lib/tax/tax-admin.ts) asks only tax groups, so a
    // rate that past sales name can still be deleted; the row keeps its name and rate.
    rateId: idRef().notNull(),
    name: text().notNull(),
    code: text(),
    /** Percent; 0 for a fixed rate. */
    rate: rate().notNull(),
    compound: boolean().notNull().default(false),
    /** A fixed rate's amount per unit (G4); null for a percent. */
    fixedAmount: money(),
    taxable: money().notNull(),
    tax: money().notNull(),
  },
  (t) => [uniqueIndex("sale_line_taxes_line_position_key").on(t.saleLineId, t.position), index("sale_line_taxes_rate_idx").on(t.rateId)],
);

/** G11: the batches a sale line's units came from; a return or a void puts them back there. */
export const saleLineBatches = table(
  "sale_line_batches",
  {
    _id: idPk(),
    saleLineId: idRef()
      .notNull()
      .references(() => saleLines._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    number: text().notNull(),
    /** A business day `YYYY-MM-DD`, or NULL for a batch without one. */
    expiry: text(),
    /** The day the batch was made (MFG), `YYYY-MM-DD`; NULL when not known. */
    manufactured: text(),
    qty: qty().notNull(),
  },
  (t) => [uniqueIndex("sale_line_batches_line_position_key").on(t.saleLineId, t.position)],
);

/**
 * One way the money came in (main-app's `POSTender`), with the drawer it went
 * into. A balance paid later (`kind = 'balance'`) carries its `request_id`.
 * It is not unique on the sale: a balance paid two ways at once gives each of
 * its tenders the same key, and the books and the customer statement group
 * them by it. The replay guard is the claim on the sale row in
 * lib/sales/collect-balance.ts (Mongo's `"tenders.requestId": { $ne }`); this
 * index only finds the key.
 */
export const saleTenders = table(
  "sale_tenders",
  {
    _id: idPk(),
    saleId: idRef()
      .notNull()
      .references(() => sales._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    method: text().$type<TenderKind>().notNull(),
    amount: money().notNull(),
    tendered: money(),
    change: money(),
    reference: varchar({ length: 120 }),
    kind: text().$type<TenderPhase>().notNull().default("sale"),
    collectedAt: at().notNull(),
    collectedBy: idRef().references((): AnyPgColumn => users.id, { name: "sale_tenders_collected_by_fkey" }),
    requestId: varchar({ length: 64 }),
    /** The register session (drawer) the money went into. */
    sessionId: idRef().references(() => registerSessions._id),
    meta: jsonb().$type<Record<string, unknown>>(),
    settlement: jsonb().$type<Record<string, unknown>>(),
  },
  (t) => [
    uniqueIndex("sale_tenders_sale_position_key").on(t.saleId, t.position),
    index("sale_tenders_sale_request_idx").on(t.saleId, t.requestId).where(sql`${t.requestId} is not null`),
    // A drawer's tenders, summed for its X and Z reports.
    index("sale_tenders_session_idx").on(t.sessionId).where(sql`${t.sessionId} is not null`),
    // The money-by-tender report and the dashboard read tenders by when they were taken.
    index("sale_tenders_collected_at_idx").on(t.collectedAt),
    check("sale_tenders_method_check", oneOf(t.method, TENDER_KINDS)),
    check("sale_tenders_kind_check", oneOf(t.kind, TENDER_PHASES)),
    check("sale_tenders_amounts_check", notNegative(t.amount, t.tendered, t.change)),
  ],
);

// ---------------------------------------------------------------------------
// Quotations

/**
 * A written price offer to a customer (docs/QUOTATION_PLAN.md §4.2): these
 * items, at these prices, until `valid_until`. Never a sale: it moves no
 * stock, no money and no journal. Its amounts are a snapshot taken when it
 * was saved (priced by lib/sales/sale-pricing.ts), so a reprint shows what
 * the customer was given. "Expired" is read from `valid_until`, never
 * stored (P6). It becomes at most one sale (P10, P11): `converted_sale_id`
 * is unique, and the sale names it back in `sales.quotation_id`.
 */
export const quotations = table(
  "quotations",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    /** Raised each time a sent or accepted quotation is edited (P9): "QT-000012 · Rev 2". */
    revision: integer().notNull().default(1),
    status: text().$type<QuotationStatus>().notNull().default("draft"),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "quotations_location_id_fkey" }),
    /** Null for a walk-in named by hand (P2). */
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "quotations_customer_id_fkey" }),
    customerName: varchar({ length: 200 }).notNull(),
    customerPhone: varchar({ length: 40 }),
    customerEmail: varchar({ length: 320 }),
    customerAddress: varchar({ length: 1000 }),
    customerTaxId: varchar({ length: 50 }),
    salespersonId: idRef().references((): AnyPgColumn => users.id, { name: "quotations_salesperson_id_fkey" }),
    createdBy: idRef().notNull().references((): AnyPgColumn => users.id, { name: "quotations_created_by_fkey" }),
    /** P7: the colleague whose limits the discounts fall within; null when they are the creator's own. */
    approvedBy: idRef().references((): AnyPgColumn => users.id, { name: "quotations_approved_by_fkey" }),
    /** Business days in the business's time zone (YYYY-MM-DD). */
    issuedOn: date().notNull(),
    validUntil: date().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    pricesIncludeTax: boolean().notNull().default(false),
    /** Net of tax when prices include it, as a sale stores it. */
    subtotal: money().notNull().default(0),
    discountTotal: money().notNull().default(0),
    taxTotal: money().notNull().default(0),
    /** Signed: what cash rounding moves the total by; 0 without it. */
    rounding: money().notNull().default(0),
    total: money().notNull().default(0),
    discount: jsonb().$type<QuotationDiscount>(),
    taxExemption: jsonb().$type<QuotationTaxExemption>(),
    /** Printed for the customer. */
    note: varchar({ length: 2000 }),
    /** Staff only. */
    internalNote: varchar({ length: 2000 }),
    terms: varchar({ length: 4000 }),
    events: jsonb().$type<QuotationEventEntry[]>().notNull().default([]),
    sentAt: at(),
    acceptedAt: at(),
    declinedAt: at(),
    convertedAt: at(),
    cancelledAt: at(),
    convertedSaleId: idRef().references((): AnyPgColumn => sales._id, { name: "quotations_converted_sale_id_fkey" }),
    /** The creating request's idempotency key. */
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("quotations_number_key").on(t.number),
    uniqueIndex("quotations_converted_sale_id_key").on(t.convertedSaleId).where(sql`${t.convertedSaleId} is not null`),
    uniqueIndex("quotations_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("quotations_status_issued_on_idx").on(t.status, t.issuedOn.desc().nullsFirst()),
    index("quotations_location_issued_on_idx").on(t.locationId, t.issuedOn.desc().nullsFirst()),
    index("quotations_customer_idx").on(t.customerId).where(sql`${t.customerId} is not null`),
    index("quotations_valid_until_idx").on(t.validUntil),
    check("quotations_status_check", oneOf(t.status, QUOTATION_STATUSES)),
    check("quotations_revision_check", sql`${t.revision} >= 1`),
    check("quotations_amounts_check", notNegative(t.subtotal, t.discountTotal, t.taxTotal, t.total)),
    check("quotations_converted_check", sql`(${t.status} = 'converted') = (${t.convertedSaleId} is not null)`),
  ],
);

/**
 * A quotation's line, a snapshot of what was offered (name, unit, price, tax).
 * A combo stays one line, its parts and how it was priced in `combo`; on
 * conversion it is a combo cart line again (lib/sales/combo-lines.ts).
 */
export const quotationLines = table(
  "quotation_lines",
  {
    _id: idPk(),
    quotationId: idRef()
      .notNull()
      .references(() => quotations._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "quotation_lines_product_id_fkey" }),
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "quotation_lines_variant_id_fkey" }),
    kind: text().$type<Exclude<ProductKind, "gift_card">>().notNull().default("stock"),
    name: varchar({ length: 500 }).notNull(),
    sku: varchar({ length: 200 }),
    unitSymbol: text().notNull(),
    unitDecimals: smallint().notNull(),
    qty: qty().notNull(),
    /** Per unit, net of tax when the quotation's prices include tax. */
    unitPrice: cost().notNull(),
    priceSource: text().$type<QuotationPriceSource>().notNull().default("catalogue"),
    lineDiscount: jsonb().$type<QuotationLineDiscount>(),
    taxGroup: jsonb().$type<QuotationLineTaxGroup>(),
    taxAmount: money().notNull().default(0),
    /** `unit_price × qty − line discount`, before the sale-wide discount and tax. */
    amount: money().notNull(),
    combo: jsonb().$type<QuotationLineCombo>(),
    note: varchar({ length: 1000 }),
  },
  (t) => [
    uniqueIndex("quotation_lines_quotation_position_key").on(t.quotationId, t.position),
    index("quotation_lines_product_idx").on(t.productId),
    check("quotation_lines_kind_check", oneOf(t.kind, QUOTATION_LINE_KINDS)),
    check("quotation_lines_price_source_check", oneOf(t.priceSource, QUOTATION_PRICE_SOURCES)),
    check("quotation_lines_unit_decimals_check", sql`${t.unitDecimals} between 0 and 6`),
    check("quotation_lines_qty_check", sql`${t.qty} > 0`),
    check("quotation_lines_combo_check", sql`(${t.kind} = 'combo') = (${t.combo} is not null)`),
    check("quotation_lines_amounts_check", notNegative(t.unitPrice, t.taxAmount, t.amount)),
  ],
);

// ---------------------------------------------------------------------------
// Orders before a sale (sale drafts), ported from Posmic's sales schema
// (docs/port-v1.1/PLAN.md §2, W1-T3)

export const SALE_DRAFT_STATUSES = ["open", "completed", "cancelled", "expired"] as const;
export type SaleDraftStatus = (typeof SALE_DRAFT_STATUSES)[number];
export const FULFILLMENT_KINDS = ["counter", "dine_in", "table", "pickup", "delivery", "shipment"] as const;
export type FulfillmentKind = (typeof FULFILLMENT_KINDS)[number];
export const SALE_DRAFT_LINE_STATUSES = ["open", "sent", "fulfilled", "void"] as const;
export type SaleDraftLineStatus = (typeof SALE_DRAFT_LINE_STATUSES)[number];

/** Who wrote a record: a person in the back office, an operator at a till, a paired device, a guest, … */
export const ACTOR_KINDS = ["member", "operator", "device", "customer", "api_key", "webhook", "system"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

/** A modifier option chosen on a line, as sold: its group's and its own names and what it added to a unit's price (already in the unit price). */
export type SaleLineModifierJson = { optionId: string; groupId: string; group: string; name: string; priceDelta: number };

/**
 * An order before it is a sale, kept on the server: a restaurant tab (its
 * `rst_tabs` row has the same id), later a pickup or an online order. Its
 * lines are rows (`sale_draft_lines`), not a JSON cart, so a kitchen ticket
 * can point at one. Completing it writes one sale (`sales.draft_id`).
 * `version` moves on every change, so two tills editing the same tab
 * conflict instead of overwriting each other. A till's own held orders stay
 * on the device (lib/pos/held-orders.ts) and are not drafts.
 */
export const saleDrafts = table(
  "sale_drafts",
  {
    _id: idPk(),
    /** Where it came from: `pos`, `qr`, … (open text). */
    source: text().notNull().default("pos"),
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "sale_drafts_customer_id_fkey" }),
    fulfillmentKind: text().$type<FulfillmentKind>().notNull().default("counter"),
    status: text().$type<SaleDraftStatus>().notNull().default("open"),
    /** When it is wanted (a pickup time). */
    scheduledFor: at(),
    /** An unpaid online order lapses here. */
    expiresAt: at(),
    /** An outside system's own order id. */
    externalRef: text(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "sale_drafts_location_id_fkey" }),
    registerId: idRef().references((): AnyPgColumn => registers._id, { name: "sale_drafts_register_id_fkey" }),
    version: integer().notNull().default(1),
    notes: text(),
    actorKind: text().$type<ActorKind>(),
    actorId: text(),
    /**
     * A sale parked for the cashier (`source` "park"): its code ("P-12"), the
     * branch's for the business day `code_day`; who parked it, as they were
     * named then; and when a till took it, and who.
     */
    code: varchar({ length: 20 }),
    codeDay: date(),
    parkedById: idRef(),
    parkedByName: text(),
    openedAt: at(),
    openedById: idRef(),
    /** A module's own facts on the order, under its key; the owning module validates them. */
    extensions: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    index("sale_drafts_location_status_idx").on(t.locationId, t.status, t.createdAt.desc().nullsFirst()),
    // A parked sale's code is the branch's once a day.
    uniqueIndex("sale_drafts_park_code_key").on(t.locationId, t.codeDay, t.code).where(sql`${t.code} is not null`),
    index("sale_drafts_customer_idx").on(t.customerId).where(sql`${t.customerId} is not null`),
    // The sweep that lapses unpaid orders.
    index("sale_drafts_expires_at_idx").on(t.expiresAt).where(sql`${t.status} = 'open' and ${t.expiresAt} is not null`),
    // An inbound order is taken once per source.
    uniqueIndex("sale_drafts_source_external_ref_key").on(t.source, t.externalRef).where(sql`${t.externalRef} is not null`),
    check("sale_drafts_park_code_check", sql`(${t.code} is null) = (${t.codeDay} is null)`),
    check("sale_drafts_status_check", oneOf(t.status, SALE_DRAFT_STATUSES)),
    check("sale_drafts_fulfillment_kind_check", oneOf(t.fulfillmentKind, FULFILLMENT_KINDS)),
    check("sale_drafts_actor_kind_check", oneOf(t.actorKind, ACTOR_KINDS)),
    check("sale_drafts_version_check", sql`${t.version} >= 1`),
  ],
);

/**
 * One line of an order: what was asked for, at the price it was offered
 * (`unit_price`, a snapshot). `modifiers` (a restaurant's "no onions") and
 * `extensions` (a module's own fields) are JSONB the owning module validates.
 */
export const saleDraftLines = table(
  "sale_draft_lines",
  {
    _id: idPk(),
    draftId: idRef()
      .notNull()
      .references(() => saleDrafts._id, { name: "sale_draft_lines_draft_id_fkey", onDelete: "cascade" }),
    position: integer().notNull(),
    productId: idRef()
      .notNull()
      .references((): AnyPgColumn => products._id, { name: "sale_draft_lines_product_id_fkey" }),
    /** Null for a product without variants. */
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "sale_draft_lines_variant_id_fkey" }),
    qty: qty().notNull(),
    unitPrice: cost().notNull(),
    modifiers: jsonb().$type<Array<Record<string, unknown>>>().notNull().default([]),
    extensions: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    status: text().$type<SaleDraftLineStatus>().notNull().default("open"),
    note: varchar({ length: 1000 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("sale_draft_lines_draft_position_key").on(t.draftId, t.position),
    index("sale_draft_lines_product_idx").on(t.productId),
    // A restaurant line's kitchen reference (the line sent; a split part keeps its root's), else its own id: the
    // kitchen's lookups from a ticket item to every line holding it (lib/restaurant's kitchen lines read it so).
    index("sale_draft_lines_kitchen_line_idx").on(sql`(coalesce(${t.extensions} ->> 'kitchenLineId', ${t._id}::text))`),
    check("sale_draft_lines_status_check", oneOf(t.status, SALE_DRAFT_LINE_STATUSES)),
    check("sale_draft_lines_amounts_check", notNegative(t.qty, t.unitPrice)),
  ],
);

// ---------------------------------------------------------------------------
// Returns

/**
 * Goods taken back against a sale, with what was refunded and how
 * (`refund_*`). `request_id` is the till's idempotency key. An exchange's
 * refund pays toward `exchange_sale_id`; what no sale spent is settled by
 * hand (`sale_return_exchange_settlements`, their sum `exchange_settled`).
 */
export const saleReturns = table(
  "sale_returns",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    saleId: idRef()
      .notNull()
      .references(() => sales._id),
    saleNumber: varchar({ length: 40 }).notNull(),
    /** BT port wave 1 (fashion): returned against a gift receipt: the refund goes to store credit, prices are not shown. */
    giftReceipt: boolean().notNull().default(false),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "sale_returns_location_id_fkey" }),
    registerId: idRef().references((): AnyPgColumn => registers._id, { name: "sale_returns_register_id_fkey" }),
    registerSessionId: idRef().references(() => registerSessions._id),
    cashierId: idRef().notNull().references((): AnyPgColumn => users.id, { name: "sale_returns_cashier_id_fkey" }),
    salespersonId: idRef().references((): AnyPgColumn => users.id, { name: "sale_returns_salesperson_id_fkey" }),
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "sale_returns_customer_id_fkey" }),
    currency: varchar({ length: 3 }).notNull(),
    reason: varchar({ length: 200 }).notNull(),
    note: varchar({ length: 1000 }),
    subtotal: money().notNull(),
    tax: money().notNull().default(0),
    total: money().notNull(),
    refundMethod: text().$type<RefundMethod>().notNull(),
    /** What went out by `refund_method`, after the due and the balances came off. */
    refundAmount: money().notNull(),
    refundReference: varchar({ length: 120 }),
    /** Cash: the drawer's `refund` event key. Store credit: the lot's idempotency key. */
    refundRequestId: varchar({ length: 80 }),
    refundStoreCreditTransactionId: idRef()
      .references((): AnyPgColumn => storeCreditTransactions._id, { name: "sale_returns_refund_store_credit_transaction_id_fkey" }),
    approval: jsonb().$type<ManagerApprovalJson>(),
    exchangeSaleId: idRef().references(() => sales._id),
    exchangeSettled: money(),
    requestId: varchar({ length: 64 }).notNull(),
    stockKey: varchar({ length: 120 }),
    returnedAt: at().notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("sale_returns_number_key").on(t.number),
    uniqueIndex("sale_returns_request_id_key").on(t.requestId),
    index("sale_returns_sale_idx").on(t.saleId),
    index("sale_returns_location_returned_at_idx").on(t.locationId, t.returnedAt.desc().nullsFirst()),
    index("sale_returns_customer_returned_at_idx").on(t.customerId, t.returnedAt.desc().nullsFirst()).where(sql`${t.customerId} is not null`),
    index("sale_returns_register_session_idx").on(t.registerSessionId).where(sql`${t.registerSessionId} is not null`),
    // An exchange's refund may be spent once.
    index("sale_returns_exchange_sale_idx").on(t.exchangeSaleId).where(sql`${t.exchangeSaleId} is not null`),
    index("sale_returns_returned_at_idx").on(t.returnedAt.desc().nullsFirst()),
    check("sale_returns_refund_method_check", oneOf(t.refundMethod, REFUND_METHODS)),
    check("sale_returns_amounts_check", notNegative(t.subtotal, t.tax, t.total, t.refundAmount, t.exchangeSettled)),
  ],
);

/** A line that came back. `_id` is the Mongo line's; `sale_line_id` the sale line it came off. */
export const saleReturnLines = table(
  "sale_return_lines",
  {
    _id: idPk(),
    returnId: idRef()
      .notNull()
      .references(() => saleReturns._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    saleLineId: idRef()
      .notNull()
      .references(() => saleLines._id),
    productId: idRef().notNull().references((): AnyPgColumn => products._id, { name: "sale_return_lines_product_id_fkey" }),
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "sale_return_lines_variant_id_fkey" }),
    kind: text().$type<ProductKind>().notNull().default("stock"),
    name: varchar({ length: 500 }).notNull(),
    sku: varchar({ length: 200 }),
    qty: qty().notNull(),
    /** BT port wave 1 (grocery weights): a returned weighed line's share of the sale line's gross and tare. */
    grossQty: qty(),
    tareQty: qty(),
    /** The sale line's net unit price. */
    unitPrice: cost().notNull(),
    /** The sale line's cost snapshot; the unit goes back at it. */
    unitCost: cost(),
    /** The net amount refunded for the line. */
    amount: money().notNull(),
    tax: money().notNull().default(0),
    condition: text().$type<ReturnCondition>().notNull().default("sellable"),
    /** Whether the units went back on the shelf. */
    restocked: boolean().notNull().default(false),
  },
  (t) => [
    uniqueIndex("sale_return_lines_return_position_key").on(t.returnId, t.position),
    index("sale_return_lines_sale_line_idx").on(t.saleLineId),
    check("sale_return_lines_kind_check", oneOf(t.kind, PRODUCT_KINDS)),
    check("sale_return_lines_condition_check", oneOf(t.condition, RETURN_CONDITIONS)),
    check("sale_return_lines_amounts_check", notNegative(t.qty, t.unitPrice, t.unitCost, t.amount, t.tax)),
  ],
);

/** G11: the batches restocked units went back into. */
export const saleReturnLineBatches = table(
  "sale_return_line_batches",
  {
    _id: idPk(),
    returnLineId: idRef()
      .notNull()
      .references(() => saleReturnLines._id, { name: "sale_return_line_batches_return_line_id_fkey", onDelete: "cascade" }),
    position: integer().notNull(),
    number: text().notNull(),
    /** A business day `YYYY-MM-DD`, or NULL. */
    expiry: text(),
    qty: qty().notNull(),
  },
  (t) => [uniqueIndex("sale_return_line_batches_line_position_key").on(t.returnLineId, t.position)],
);

/** L1: part of a refund given back where the sale took it from (`refund.balances`): points, a gift card, store credit. */
export const saleReturnBalanceRefunds = table(
  "sale_return_balance_refunds",
  {
    _id: idPk(),
    returnId: idRef()
      .notNull()
      .references(() => saleReturns._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    method: text().$type<BalanceRefundMethod>().notNull(),
    amount: money().notNull(),
    /** loyalty: the points given back. */
    points: bigint({ mode: "number" }),
    /** gift_card: the card and what it holds after. */
    cardNumber: varchar({ length: 40 }),
    balanceAfter: money(),
    /** The gift card, loyalty or store credit row that gave it back. */
    transactionId: varchar({ length: 40 }),
  },
  (t) => [
    uniqueIndex("sale_return_balance_refunds_return_position_key").on(t.returnId, t.position),
    check("sale_return_balance_refunds_method_check", oneOf(t.method, BALANCE_REFUND_METHODS)),
    check("sale_return_balance_refunds_amounts_check", notNegative(t.amount, t.balanceAfter)),
  ],
);

/** Q1: exchange credit no sale spent, settled by hand: made the customer's store credit, or paid out in cash from a drawer. */
export const saleReturnExchangeSettlements = table(
  "sale_return_exchange_settlements",
  {
    _id: idPk(),
    returnId: idRef()
      .notNull()
      .references(() => saleReturns._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    kind: text().$type<ExchangeSettlementKind>().notNull(),
    amount: money().notNull(),
    at: at().notNull(),
    by: idRef().notNull().references((): AnyPgColumn => users.id, { name: "sale_return_exchange_settlements_by_fkey" }),
    byName: varchar({ length: 200 }),
    /** Store credit: the lot it became. */
    storeCreditTransactionId: idRef()
      .references((): AnyPgColumn => storeCreditTransactions._id, { name: "sale_return_exchange_settlements_store_credit_txn_id_fkey" }),
    /** Cash: the drawer it left (a `refund` cash event keyed `request_id`). */
    registerSessionId: idRef().references(() => registerSessions._id, { name: "sale_return_exchange_settlements_register_session_id_fkey" }),
    requestId: varchar({ length: 64 }).notNull(),
  },
  (t) => [
    uniqueIndex("sale_return_exchange_settlements_return_position_key").on(t.returnId, t.position),
    // The money by tender: exchange credit paid out in cash, on the day it went.
    index("sale_return_exchange_settlements_at_idx").on(t.at),
    check("sale_return_exchange_settlements_kind_check", oneOf(t.kind, EXCHANGE_SETTLEMENT_KINDS)),
    check("sale_return_exchange_settlements_amount_check", notNegative(t.amount)),
  ],
);

// ---------------------------------------------------------------------------
// Register sessions

/**
 * One till's drawer from opening to closing. What it should hold is worked
 * out while it is open (tenders and cash events); at closing the answer is
 * written down with the count (`register_session_closings`, the Z report).
 * Opening is idempotent on `open_request_id`; one open session per register.
 */
export const registerSessions = table(
  "register_sessions",
  {
    _id: idPk(),
    /** The Z number. */
    number: varchar({ length: 40 }).notNull(),
    registerId: idRef().notNull().references((): AnyPgColumn => registers._id, { name: "register_sessions_register_id_fkey" }),
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "register_sessions_location_id_fkey" }),
    currency: varchar({ length: 3 }).notNull(),
    status: text().$type<RegisterSessionStatus>().notNull().default("open"),
    openedBy: idRef().notNull().references((): AnyPgColumn => users.id, { name: "register_sessions_opened_by_fkey" }),
    openedAt: at().notNull(),
    openingFloat: money().notNull().default(0),
    /** The float note by note, when it was counted that way. */
    openingCount: jsonb().$type<CashCountLineJson[]>(),
    /** What the register's last shift left in the drawer, when it said. */
    openingExpected: money(),
    openingNote: varchar({ length: 1000 }),
    openRequestId: varchar({ length: 64 }).notNull(),
    closedBy: idRef().references((): AnyPgColumn => users.id, { name: "register_sessions_closed_by_fkey" }),
    closedAt: at(),
    closeRequestId: varchar({ length: 64 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("register_sessions_number_key").on(t.number),
    // One open drawer per register.
    uniqueIndex("register_sessions_open_register_key").on(t.registerId).where(sql`${t.status} = 'open'`),
    uniqueIndex("register_sessions_open_request_id_key").on(t.openRequestId),
    index("register_sessions_register_opened_at_idx").on(t.registerId, t.openedAt.desc().nullsFirst()),
    index("register_sessions_location_opened_at_idx").on(t.locationId, t.openedAt.desc().nullsFirst()),
    index("register_sessions_opened_at_idx").on(t.openedAt.desc().nullsFirst()),
    check("register_sessions_status_check", oneOf(t.status, REGISTER_SESSION_STATUSES)),
    check("register_sessions_amounts_check", notNegative(t.openingFloat, t.openingExpected)),
  ],
);

/**
 * Every offline pass the server handed a till (lib/pos/offline-pass.ts). A
 * sale queued offline counts as offline only when no newer pass had gone to
 * its register before the sale was taken: a till that kept talking to the
 * server cannot date a sale back past its own last contact. Each register's
 * rows older than the longest offline window are removed as new ones are
 * written (lib/pos/offline-pass-registry.ts).
 */
export const posOfflinePasses = table(
  "pos_offline_passes",
  {
    _id: idPk(),
    registerId: idRef()
      .notNull()
      .references((): AnyPgColumn => registers._id, { name: "pos_offline_passes_register_id_fkey", onDelete: "cascade" }),
    /** Who was at the till: the colleague switched in with their PIN, else the signed-in account. */
    operatorId: idRef().notNull(),
    issuedAt: at().notNull(),
  },
  (t) => [index("pos_offline_passes_register_issued_at_idx").on(t.registerId, t.issuedAt)],
);

/**
 * Money put in or taken out of a drawer, a refund paid from it, or the drawer
 * opened for no sale. `request_id` is unique on the session: the
 * `"cashEvents.requestId": { $ne }` guard of lib/pos/register-session.ts.
 */
export const registerCashEvents = table(
  "register_cash_events",
  {
    _id: idPk(),
    registerSessionId: idRef()
      .notNull()
      .references(() => registerSessions._id, { name: "register_cash_events_register_session_id_fkey", onDelete: "cascade" }),
    position: integer().notNull(),
    kind: text().$type<CashEventKind>().notNull(),
    amount: money().notNull(),
    reason: varchar({ length: 300 }),
    by: idRef().notNull().references((): AnyPgColumn => users.id, { name: "register_cash_events_by_fkey" }),
    at: at().notNull(),
    /** The sale or return a refund event paid out for. */
    saleId: idRef().references(() => sales._id),
    returnId: idRef().references(() => saleReturns._id),
    returnNumber: varchar({ length: 40 }),
    approval: jsonb().$type<ManagerApprovalJson>(),
    requestId: varchar({ length: 80 }).notNull(),
  },
  (t) => [
    uniqueIndex("register_cash_events_session_position_key").on(t.registerSessionId, t.position),
    uniqueIndex("register_cash_events_session_request_key").on(t.registerSessionId, t.requestId),
    check("register_cash_events_kind_check", oneOf(t.kind, CASH_EVENT_KINDS)),
    check("register_cash_events_amount_check", notNegative(t.amount)),
  ],
);

/**
 * A session's `closing`: what each tender should have taken, what was
 * counted, and the difference, kept as it was even if a sale is later
 * refunded. One row per closed session, keyed by it.
 */
export const registerSessionClosings = table(
  "register_session_closings",
  {
    registerSessionId: idRef()
      .primaryKey()
      .references(() => registerSessions._id, { name: "register_session_closings_register_session_id_fkey", onDelete: "cascade" }),
    /** Per tender; `cash` includes the float and the cash events. */
    expected: jsonb().$type<TenderTotalsJson>().notNull(),
    counted: jsonb().$type<TenderTotalsJson>().notNull(),
    /** `counted − expected`, per tender. */
    variance: jsonb().$type<TenderTotalsJson>().notNull(),
    totalVariance: money().notNull(),
    salesCount: integer().notNull(),
    grossSales: money().notNull(),
    refunds: money().notNull(),
    cashIn: money().notNull(),
    cashOut: money().notNull(),
    /** G2: dues customers paid at this till, every method, and the cash part of them. */
    receipts: money().notNull().default(0),
    receiptsCash: money().notNull().default(0),
    coreDepositsIn: money().notNull().default(0),
    coreDepositsOut: money().notNull().default(0),
    /**
     * HC lane B (D-811, HC-03): the front desk's money in this drawer: guests' deposits, folio payments and refunds (a deposit's
     * or a settlement's), every method; and their cash parts, in `expected.cash` (in for the first two, out for refunds).
     */
    hotelDeposits: money().notNull().default(0),
    hotelDepositsCash: money().notNull().default(0),
    hotelPayments: money().notNull().default(0),
    hotelPaymentsCash: money().notNull().default(0),
    hotelRefunds: money().notNull().default(0),
    hotelRefundsCash: money().notNull().default(0),
    note: varchar({ length: 1000 }),
    /** The counted cash note by note; it adds up to `counted.cash`. */
    cashCount: jsonb().$type<CashCountLineJson[]>(),
    /** Of the counted cash, what stays as the next float, and what went to the safe or the bank. */
    cashLeft: money(),
    cashDropped: money(),
    /** Each cashier's part, as it stood at closing. */
    byCashier: jsonb().$type<CashierTotalsJson[]>(),
    /** A count off past Settings → POS's limit: who said yes, and when from the back office. */
    approvedBy: idRef().references((): AnyPgColumn => users.id, { name: "register_session_closings_approved_by_fkey" }),
    approvedAt: at(),
    /** A close replayed from offline that no one could approve at the counter. */
    needsApproval: boolean().notNull().default(false),
  },
  (t) => [check("register_session_closings_amounts_check", notNegative(t.cashLeft, t.cashDropped))],
);

// ---------------------------------------------------------------------------
// Gift cards

/**
 * A gift card (L1): money a holder carries with the business. `code` is the
 * bearer secret, normalised and unique; every screen shows `number` and
 * `last4`. `balance`, `loaded` and `redeemed` move only by a conditional
 * update in the same transaction as a `gift_card_transactions` row.
 */
export const giftCards = table(
  "gift_cards",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    /** Secret: read only where the card must be found or revealed. */
    code: varchar({ length: 40 }).notNull(),
    last4: varchar({ length: 4 }).notNull(),
    /** scrypt, when the card has a PIN. Secret, as are the PIN lock columns after it. */
    pinHash: varchar({ length: 300 }),
    hasPin: boolean().notNull().default(false),
    /** Wrong PINs since the last right one. */
    pinFailedAttempts: integer().notNull().default(0),
    pinLockedUntil: at(),
    /** Locks in a row; each lasts longer. */
    pinLockouts: integer().notNull().default(0),
    currency: varchar({ length: 3 }).notNull(),
    initialValue: money().notNull(),
    balance: money().notNull(),
    /** Σ issue + reload. */
    loaded: money().notNull(),
    /** Σ redeem − refund. */
    redeemed: money().notNull().default(0),
    status: text().$type<GiftCardStatus>().notNull().default("active"),
    expiresAt: at(),
    /** The `expires_at` the expiry reminder was last sent for. */
    expiryReminderFor: at(),
    issuedAt: at().notNull(),
    issuedBy: idRef().references((): AnyPgColumn => users.id, { name: "gift_cards_issued_by_fkey" }),
    issuedByName: varchar({ length: 200 }),
    issuedSaleId: idRef().references(() => sales._id),
    issuedSaleNumber: varchar({ length: 40 }),
    issuedSaleLineId: idRef().references(() => saleLines._id),
    /** Where the card came from; cards written before the field read `sale`. */
    source: text().$type<GiftCardSource>().notNull().default("sale"),
    issuePurpose: text().$type<GiftCardIssuePurpose>(),
    importBatchId: varchar({ length: 80 }),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "gift_cards_location_id_fkey" }),
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "gift_cards_customer_id_fkey" }),
    /** Where the code was emailed, when the buyer asked. */
    recipientEmail: varchar({ length: 320 }),
    note: varchar({ length: 500 }),
    lastUsedAt: at(),
    voidedAt: at(),
    voidedBy: idRef().references((): AnyPgColumn => users.id, { name: "gift_cards_voided_by_fkey" }),
    voidedByName: varchar({ length: 200 }),
    voidReason: varchar({ length: 500 }),
    /** Set while the card is `blocked`. */
    blockedAt: at(),
    blockedBy: idRef().references((): AnyPgColumn => users.id, { name: "gift_cards_blocked_by_fkey" }),
    blockedByName: varchar({ length: 200 }),
    blockReason: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gift_cards_code_key").on(t.code),
    uniqueIndex("gift_cards_number_key").on(t.number),
    index("gift_cards_status_issued_at_idx").on(t.status, t.issuedAt.desc().nullsFirst()),
    index("gift_cards_issued_at_idx").on(t.issuedAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    // R7's daily job: cards expiring soon, and expired with money left.
    index("gift_cards_status_expires_at_idx").on(t.status, t.expiresAt).where(sql`${t.expiresAt} is not null`),
    index("gift_cards_customer_issued_at_idx").on(t.customerId, t.issuedAt.desc().nullsFirst()).where(sql`${t.customerId} is not null`),
    index("gift_cards_issued_sale_idx").on(t.issuedSaleId).where(sql`${t.issuedSaleId} is not null`),
    index("gift_cards_last4_idx").on(t.last4),
    check("gift_cards_status_check", oneOf(t.status, GIFT_CARD_STATUSES)),
    check("gift_cards_source_check", oneOf(t.source, GIFT_CARD_SOURCES)),
    check("gift_cards_issue_purpose_check", oneOf(t.issuePurpose, GIFT_CARD_ISSUE_PURPOSES)),
    check(
      "gift_cards_amounts_check",
      notNegative(t.initialValue, t.balance, t.loaded, t.redeemed, t.pinFailedAttempts, t.pinLockouts),
    ),
  ],
);

/**
 * One movement of a gift card's balance. `amount` is positive, the kind says
 * which way; `balance_after` is the card's balance once it applied.
 * Append-only (T3.7's trigger); `key` makes a retried write a no-op.
 */
export const giftCardTransactions = table(
  "gift_card_transactions",
  {
    _id: idPk(),
    giftCardId: idRef()
      .notNull()
      .references(() => giftCards._id),
    /** The card's number, so a list reads without a join. */
    cardNumber: varchar({ length: 40 }).notNull(),
    kind: text().$type<GiftCardTransactionKind>().notNull(),
    amount: money().notNull(),
    balanceAfter: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    saleId: idRef().references(() => sales._id),
    saleNumber: varchar({ length: 40 }),
    saleLineId: idRef().references(() => saleLines._id),
    returnId: idRef().references(() => saleReturns._id),
    returnNumber: varchar({ length: 40 }),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "gift_card_transactions_location_id_fkey" }),
    /** An `issue` row's origin; NULL on a sale's. */
    source: text().$type<GiftCardSource>(),
    /**
     * A manual void's answer: the customer whose store credit took the
     * balance, or NULL when it went to income. Read only when
     * `store_credit_set`: Mongo told "no answer" (every other row, and voids
     * written before R12, whose journal reads the card's customer) from
     * "income" (null) by the field being absent.
     */
    storeCreditCustomerId: idRef()
      .references((): AnyPgColumn => customers._id, { name: "gift_card_transactions_store_credit_customer_id_fkey" }),
    /** Whether `store_credit_customer_id` holds the void's answer (Mongo: the field was written). */
    storeCreditSet: boolean().notNull().default(false),
    key: varchar({ length: 240 }).notNull(),
    by: idRef().references((): AnyPgColumn => users.id, { name: "gift_card_transactions_by_fkey" }),
    byName: varchar({ length: 200 }),
    note: varchar({ length: 500 }),
    at: at().notNull().defaultNow(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("gift_card_transactions_key_key").on(t.key),
    // A card's history, newest first.
    index("gift_card_transactions_card_at_idx").on(t.giftCardId, t.at.desc().nullsFirst(), t._id.desc().nullsFirst()),
    // A sale's movements (its receipt, its void).
    index("gift_card_transactions_sale_kind_idx").on(t.saleId, t.kind).where(sql`${t.saleId} is not null`),
    // The reports: issued and redeemed in a period.
    index("gift_card_transactions_kind_at_idx").on(t.kind, t.at.desc().nullsFirst()),
    check("gift_card_transactions_kind_check", oneOf(t.kind, GIFT_CARD_TRANSACTION_KINDS)),
    check("gift_card_transactions_source_check", oneOf(t.source, GIFT_CARD_SOURCES)),
    check("gift_card_transactions_store_credit_check", sql`${t.storeCreditSet} or ${t.storeCreditCustomerId} is null`),
    check("gift_card_transactions_amounts_check", notNegative(t.amount, t.balanceAfter)),
  ],
);

// ---------------------------------------------------------------------------
// Loyalty

/**
 * One movement of a customer's loyalty points, the truth behind the
 * customer's points cache. `points` is signed and whole, never 0; `value` is
 * what they are worth at `value_per_point`, signed the same way.
 * Append-only (T3.7's trigger); `key` makes a retried write a no-op.
 */
export const loyaltyTransactions = table(
  "loyalty_transactions",
  {
    _id: idPk(),
    customerId: idRef().notNull().references((): AnyPgColumn => customers._id, { name: "loyalty_transactions_customer_id_fkey" }),
    kind: text().$type<LoyaltyTransactionKind>().notNull(),
    points: bigint({ mode: "number" }).notNull(),
    value: money().notNull(),
    valuePerPoint: exactNumber().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    /** earn: the amount that earned the points. */
    basis: money(),
    basisLines: jsonb().$type<LoyaltyBasisLineJson[]>(),
    /** earn: points per currency unit after the tier's multiplier. */
    rate: exactNumber(),
    /** earn: the customer's tier when the sale was made. */
    tier: varchar({ length: 40 }),
    /** earn, the first of a sale that earns as its money comes in: the points the whole sale earns once paid. */
    planPoints: bigint({ mode: "number" }),
    /** …and what points and gift cards had paid when the plan was set. */
    planNonEarning: money(),
    /** reverse: what it takes back. */
    reverses: text().$type<"earn" | "redeem">(),
    saleId: idRef().references(() => sales._id),
    saleNumber: varchar({ length: 40 }),
    returnId: idRef().references(() => saleReturns._id),
    returnNumber: varchar({ length: 40 }),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "loyalty_transactions_location_id_fkey" }),
    key: varchar({ length: 240 }).notNull(),
    by: idRef().references((): AnyPgColumn => users.id, { name: "loyalty_transactions_by_fkey" }),
    byName: varchar({ length: 200 }),
    /** adjust: why. */
    reason: varchar({ length: 500 }),
    /** The customer's points cache once this row moved it. A snapshot, never checked: a drifted cache must not stop the row. */
    balanceAfter: exactNumber(),
    at: at().notNull().defaultNow(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("loyalty_transactions_key_key").on(t.key),
    // A customer's history, newest first; their balance and lifetime earned.
    index("loyalty_transactions_customer_at_idx").on(t.customerId, t.at.desc().nullsFirst(), t._id.desc().nullsFirst()),
    // A sale's points (the receipt, a return's proportional reversal, a void).
    index("loyalty_transactions_sale_kind_idx").on(t.saleId, t.kind).where(sql`${t.saleId} is not null`),
    // The reports: issued and redeemed in a period.
    index("loyalty_transactions_kind_at_idx").on(t.kind, t.at.desc().nullsFirst()),
    // The points breakdowns: a period's rows, at a branch or every branch.
    index("loyalty_transactions_at_location_idx").on(t.at, t.locationId),
    check("loyalty_transactions_kind_check", oneOf(t.kind, LOYALTY_TRANSACTION_KINDS)),
    check("loyalty_transactions_reverses_check", oneOf(t.reverses, LOYALTY_REVERSES)),
    check("loyalty_transactions_points_check", sql`${t.points} <> 0`),
    check("loyalty_transactions_amounts_check", notNegative(t.valuePerPoint, t.basis, t.rate, t.planPoints, t.planNonEarning)),
  ],
);

// ---------------------------------------------------------------------------
// Customer receipts and write-offs

/**
 * Money a customer paid toward what they owe, into one cash or bank account,
 * allocated across their dues; the rest stays as an advance
 * (`unallocated_amount`). Never edited or deleted: undone by a reversal.
 * `allocation_keys` are the caller keys of later applications and refunds of
 * the advance, so a replay changes nothing.
 */
export const customerReceipts = table(
  "customer_receipts",
  {
    _id: idPk(),
    number: text().notNull(),
    customerId: idRef().notNull().references((): AnyPgColumn => customers._id, { name: "customer_receipts_customer_id_fkey" }),
    customerName: varchar({ length: 200 }).notNull(),
    /** The branch the money was received at. */
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "customer_receipts_location_id_fkey" }),
    channel: text().$type<"backoffice" | "pos">().notNull().default("backoffice"),
    registerId: idRef().references((): AnyPgColumn => registers._id, { name: "customer_receipts_register_id_fkey" }),
    /** The till's open session: a cash receipt is part of that drawer's count. */
    registerSessionId: idRef().references(() => registerSessions._id),
    receivedAt: at().notNull(),
    method: text().$type<MoneyMethod>().notNull(),
    /** The cash or bank account the money landed in. */
    accountId: idRef().notNull().references((): AnyPgColumn => ledgerAccounts._id, { name: "customer_receipts_account_id_fkey" }),
    /** The branch whose cash that account is, when it is one branch's; NULL = `location_id`. */
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "customer_receipts_account_location_id_fkey" }),
    amount: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 2000 }),
    allocatedAmount: money().notNull().default(0),
    /** `amount − allocated_amount − refunded_amount`. */
    unallocatedAmount: money().notNull().default(0),
    allocationKeys: text().array().notNull().default(sql`'{}'::text[]`),
    /** Σ advance refunds not undone. */
    refundedAmount: money().notNull().default(0),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "customer_receipts_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "customer_receipts_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("customer_receipts_number_key").on(t.number),
    index("customer_receipts_received_at_idx").on(t.receivedAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("customer_receipts_customer_received_at_idx").on(t.customerId, t.receivedAt.desc().nullsFirst()),
    index("customer_receipts_location_received_at_idx").on(t.locationId, t.receivedAt.desc().nullsFirst()),
    // Advances waiting to be applied.
    index("customer_receipts_customer_unallocated_idx").on(t.customerId, t.unallocatedAmount),
    // A drawer's receipts, for its X and Z totals.
    index("customer_receipts_register_session_idx").on(t.registerSessionId).where(sql`${t.registerSessionId} is not null`),
    uniqueIndex("customer_receipts_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("customer_receipts_status_reversed_at_idx").on(t.status, t.reversedAt),
    check("customer_receipts_channel_check", oneOf(t.channel, RECEIPT_CHANNELS)),
    check("customer_receipts_method_check", oneOf(t.method, MONEY_METHODS)),
    check("customer_receipts_status_check", oneOf(t.status, POSTED_STATUSES)),
    check("customer_receipts_amount_check", sql`${t.amount} > 0`),
    check("customer_receipts_amounts_check", notNegative(t.allocatedAmount, t.unallocatedAmount, t.refundedAmount)),
  ],
);

/**
 * What a receipt paid on one credit sale's due, or on an opening due (one of
 * the two). `batch` is `receipt` for what it paid when taken, otherwise the
 * later application of the advance it belongs to. `_id` is the Mongo
 * allocation's.
 */
export const customerReceiptAllocations = table(
  "customer_receipt_allocations",
  {
    _id: idPk(),
    receiptId: idRef()
      .notNull()
      .references(() => customerReceipts._id, { name: "customer_receipt_allocations_receipt_id_fkey", onDelete: "cascade" }),
    position: integer().notNull(),
    saleId: idRef().references(() => sales._id),
    openingDueId: idRef().references((): AnyPgColumn => openingDues._id, { name: "customer_receipt_allocations_opening_due_id_fkey" }),
    /** The number of the sale or opening due it pays. */
    saleNumber: varchar({ length: 40 }).notNull(),
    /** That sale's (or opening due's) branch: the receivable was booked there. */
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "customer_receipt_allocations_location_id_fkey" }),
    amount: money().notNull(),
    at: at().notNull(),
    batch: varchar({ length: 200 }).notNull(),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "customer_receipt_allocations_by_user_id_fkey" }),
    byName: varchar({ length: 120 }),
  },
  (t) => [
    uniqueIndex("customer_receipt_allocations_receipt_position_key").on(t.receiptId, t.position),
    // The sale's receipts: the void guard, the sale's detail.
    index("customer_receipt_allocations_sale_idx").on(t.saleId),
    index("customer_receipt_allocations_opening_due_idx").on(t.openingDueId).where(sql`${t.openingDueId} is not null`),
    // The sales reports: what receipts paid on sales in a period.
    index("customer_receipt_allocations_at_idx").on(t.at),
    check("customer_receipt_allocations_pays_check", sql`${t.saleId} is not null or ${t.openingDueId} is not null`),
    check("customer_receipt_allocations_amount_check", sql`${t.amount} > 0`),
  ],
);

/**
 * Money review gap 2: part of a receipt's advance paid back to the customer
 * from a cash or bank account; undone (`reversed_at`) it goes back on the
 * advance. `_id` is the Mongo refund's.
 */
export const customerAdvanceRefunds = table(
  "customer_advance_refunds",
  {
    _id: idPk(),
    receiptId: idRef()
      .notNull()
      .references(() => customerReceipts._id, { onDelete: "cascade" }),
    position: integer().notNull(),
    amount: money().notNull(),
    /** When the money left. */
    at: at().notNull(),
    method: text().$type<MoneyMethod>().notNull(),
    /** The cash or bank account it left. */
    accountId: idRef().notNull().references((): AnyPgColumn => ledgerAccounts._id, { name: "customer_advance_refunds_account_id_fkey" }),
    /** The branch whose cash that account is, when it is one branch's; NULL = the receipt's branch. */
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "customer_advance_refunds_account_location_id_fkey" }),
    reference: varchar({ length: 120 }),
    reason: varchar({ length: 500 }).notNull(),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "customer_advance_refunds_by_user_id_fkey" }),
    byName: varchar({ length: 120 }),
    /** The caller's key: a replay finds it and changes nothing. */
    key: varchar({ length: 200 }),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "customer_advance_refunds_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
  },
  (t) => [
    uniqueIndex("customer_advance_refunds_receipt_position_key").on(t.receiptId, t.position),
    check("customer_advance_refunds_method_check", oneOf(t.method, MONEY_METHODS)),
    check("customer_advance_refunds_amount_check", sql`${t.amount} > 0`),
  ],
);

/**
 * Money review gap 1: what a customer owes that the business gives up on, a
 * settlement's small rest or a bad debt. Each line takes its amount off one
 * credit sale's or opening due's due. Never edited: undone as a whole.
 */
export const customerWriteOffs = table(
  "customer_write_offs",
  {
    _id: idPk(),
    customerId: idRef().notNull().references((): AnyPgColumn => customers._id, { name: "customer_write_offs_customer_id_fkey" }),
    customerName: varchar({ length: 200 }).notNull(),
    kind: text().$type<WriteOffKind>().notNull(),
    /** A settlement: the receipt it was given with (reversing that receipt undoes it too). */
    receiptId: idRef().references(() => customerReceipts._id),
    receiptNumber: varchar({ length: 40 }),
    writtenOffAt: at().notNull(),
    amount: money().notNull(),
    currency: varchar({ length: 3 }).notNull(),
    reason: varchar({ length: 500 }).notNull(),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "customer_write_offs_reversed_by_user_id_fkey" }),
    reversedByName: varchar({ length: 120 }),
    reversalReason: varchar({ length: 500 }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "customer_write_offs_created_by_user_id_fkey" }),
    createdByName: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    index("customer_write_offs_customer_written_off_at_idx").on(t.customerId, t.writtenOffAt.desc().nullsFirst()),
    index("customer_write_offs_written_off_at_idx").on(t.writtenOffAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("customer_write_offs_receipt_idx").on(t.receiptId).where(sql`${t.receiptId} is not null`),
    uniqueIndex("customer_write_offs_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("customer_write_offs_kind_check", oneOf(t.kind, WRITE_OFF_KINDS)),
    check("customer_write_offs_status_check", oneOf(t.status, POSTED_STATUSES)),
    check("customer_write_offs_amount_check", sql`${t.amount} > 0`),
  ],
);

/** One due a write-off took its amount off. `_id` is the Mongo line's. */
export const customerWriteOffLines = table(
  "customer_write_off_lines",
  {
    _id: idPk(),
    writeOffId: idRef()
      .notNull()
      .references(() => customerWriteOffs._id, { name: "customer_write_off_lines_write_off_id_fkey", onDelete: "cascade" }),
    position: integer().notNull(),
    saleId: idRef().references(() => sales._id),
    openingDueId: idRef().references((): AnyPgColumn => openingDues._id, { name: "customer_write_off_lines_opening_due_id_fkey" }),
    /** The sale's or opening due's number. */
    number: varchar({ length: 40 }).notNull(),
    /** Its branch: the receivable was booked there, so is the write-off. */
    locationId: idRef().notNull().references((): AnyPgColumn => locations._id, { name: "customer_write_off_lines_location_id_fkey" }),
    amount: money().notNull(),
  },
  (t) => [
    uniqueIndex("customer_write_off_lines_write_off_position_key").on(t.writeOffId, t.position),
    // The sale's write-offs: the void guard, the as-of aging.
    index("customer_write_off_lines_sale_idx").on(t.saleId),
    index("customer_write_off_lines_opening_due_idx").on(t.openingDueId).where(sql`${t.openingDueId} is not null`),
    check("customer_write_off_lines_amount_check", sql`${t.amount} > 0`),
  ],
);
