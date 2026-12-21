import { currencyMinorUnitExponent, quantizeToCurrency } from "@/lib/intl/money";
import { journalKey, type AccountRef, type JournalLineInput } from "@/lib/accounting/journal-lines";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import {
  normalizeAccountingSettings,
  type AccountingSettings,
} from "@/lib/settings/sections/accounting";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import type { ProductKind } from "@/lib/products/product-kinds";
import type { RefundMethod } from "@/lib/sales/sale-types";

/**
 * The posting rules (PLAN §4.7): pure functions from a document to the
 * journal it posts. No database, no clock: the same document always gives
 * the same journal with the same key, which is what lets the reconcile
 * replay history through these same rules and post nothing twice.
 *
 * Every rule names system keys only, plus the cash or bank account the
 * business chose (Settings → Accounting, via `PostingAccounts`). Every line
 * carries the document's branch.
 *
 * **One money event, one journal.** A sale's tenders are part of the sale:
 * paying with store credit, points or a gift card is the sale's debit to
 * that liability, and selling a gift card is the sale's credit to
 * `gift_card_liability` (never revenue). Likewise a return's balances-first
 * refund and a void's give-back. So the rows L1 and M3 write for those
 * (a redeem, a card issued or reloaded with a sale, a lot given back on a
 * return) post NOTHING of their own: `loyaltyJournal`, `giftCardJournal` and
 * `storeCreditJournal` return null for them, and only the events with no
 * sale behind them (points earned, taken back or adjusted; a card voided by
 * hand; goodwill, expiry) post by themselves.
 *
 * Rules return `null` when the document posts nothing (nothing of value
 * moved, or another document's journal carries it).
 *
 * **Adding a rule** (G2, G3): add a function here returning a
 * `JournalDraft` (key from the document's id and what the journal is FOR,
 * never a timestamp or a counter); add its source kind to
 * `journal-sources.ts` if new; pin its lines and balance in
 * `tests/accounting-postings.test.ts`; post it from a `post…Safely` in
 * post-events.ts and replay it in the reconcile.
 */

// ---------------------------------------------------------------------------
// The documents as the rules read them
//
// Each rule names only the fields it reads. An id is `unknown`: a rule only
// ever turns it into a string, so a document read from PostgreSQL (ids as
// strings) and one built in a test both fit.
// ---------------------------------------------------------------------------

export interface SaleTenderLike {
  method: TenderKind;
  amount: number;
  /** "sale" (taken with the sale) or "balance" (a deposit's balance later); none: the sale's. */
  kind?: "sale" | "balance" | null;
  collectedAt: Date;
  requestId?: string | null;
  meta?: Record<string, unknown> | null;
}

export interface SaleLineDoc {
  _id: unknown;
  kind: ProductKind;
  qty: number;
  unitPrice: number;
  amount: number;
  saleDiscount: number;
  /** The line's taxable base and tax, when it carries tax. */
  tax: { taxable: number; tax: number } | null;
  unitCost?: number | null;
}

export interface SaleLike {
  _id: unknown;
  number: string;
  channel: string;
  locationId: unknown;
  customerId?: unknown;
  tenders: ReadonlyArray<SaleTenderLike>;
  lines: ReadonlyArray<SaleLineDoc>;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  rounding?: { adjustment: number } | null;
  soldAt: Date;
  dueKind?: string | null;
}

export interface SaleReturnLike {
  _id: unknown;
  number: string;
  saleNumber: string;
  locationId: unknown;
  customerId?: unknown;
  lines: ReadonlyArray<{ saleLineId: unknown; kind: ProductKind; qty: number; amount: number; tax: number; restocked: boolean; unitCost?: number | null }>;
  total: number;
  refund: {
    method: RefundMethod;
    amount: number;
    balances?: ReadonlyArray<{ method: "store_credit" | "gift_card" | "loyalty"; amount: number }> | null;
  };
  returnedAt: Date;
}

export interface ExchangeSettlementLike {
  _id: unknown;
  kind: "store_credit" | "cash";
  amount: number;
  at: Date;
}

export interface LoyaltyTransactionLike {
  _id: unknown;
  /** `expire` (CRM 2 P32): its points are negative, so it books as an adjustment taking points off. */
  kind: "earn" | "redeem" | "reverse" | "adjust" | "expire";
  reverses?: "earn" | "redeem" | null;
  value: number;
  points: number;
  locationId?: unknown;
  customerId: unknown;
  at: Date;
  saleNumber?: string | null;
  returnNumber?: string | null;
  reason?: string | null;
}

export interface GiftCardTransactionLike {
  _id: unknown;
  kind: "issue" | "reload" | "redeem" | "refund" | "void" | "expire";
  source?: string | null;
  saleId?: unknown;
  returnId?: unknown;
  amount: number;
  at: Date;
  locationId?: unknown;
  giftCardId: unknown;
  cardNumber: string;
  /** R12: whose store credit a void's balance went to (null: income); absent on a void written before. */
  storeCreditCustomerId?: unknown;
}

export interface StoreCreditTransactionLike {
  _id: unknown;
  type: string;
  source: string;
  amount: number;
  locationId?: unknown;
  customerId: unknown;
  createdAt: Date;
}

export interface GoodsReceiptLike {
  _id: unknown;
  number: string;
  supplierId: unknown;
  supplierName: string;
  locationId: unknown;
  receivedAt: Date;
  lines: ReadonlyArray<{ quantity: number; unitCost: number; reversedUnitCost?: number | null }>;
  status?: string | null;
  reversedStockValue?: number | null;
  reversedAt?: Date | null;
  reversalReason?: string | null;
  updatedAt: Date;
}

export interface SupplierBillLike {
  _id: unknown;
  number: string;
  supplierId: unknown;
  supplierName: string;
  supplierReference?: string | null;
  locationId: unknown;
  billDate: Date;
  total: number;
  /** G17: the business accounts for the tax (output and input at once); `total` leaves it out. */
  reverseCharge?: boolean | null;
  lines: ReadonlyArray<{ kind: string; variance?: number | null; taxable: number; taxAmount: number }>;
}

export interface PurchaseReturnApplicationLike {
  batch?: string | null;
  locationId?: unknown;
  amount: number;
  at?: Date | null;
  billNumber: string;
}

export interface PurchaseReturnLike {
  _id: unknown;
  number: string;
  supplierId: unknown;
  supplierName: string;
  locationId: unknown;
  returnedAt: Date;
  updatedAt: Date;
  unbilledValue: number;
  billedTaxable: number;
  billedTax: number;
  /** G17: the part of `billedTax` reverse-charge bills carried. */
  reverseChargeTax?: number | null;
  lines: ReadonlyArray<{ quantity: number; unitCost: number; stockUnitCost?: number | null }>;
  appliedToBills?: ReadonlyArray<PurchaseReturnApplicationLike> | null;
}

export interface SupplierRefundLike {
  _id: unknown;
  amount: number;
  at: Date;
  accountId: unknown;
  method?: string | null;
  /** The branch whose cash the account is (stored when paid); none = the document's branch. */
  accountLocationId?: unknown;
}

export interface StockAdjustmentLike {
  _id: unknown;
  number: string;
  status: string;
  locationId: unknown;
  reason: string;
  movementKind?: string | null;
  source?: { kind?: string | null; id?: unknown; number?: string | null } | null;
  lines: ReadonlyArray<{ qtyChange: number; unitCost?: number | null }>;
  appliedAt?: Date | null;
  decidedAt?: Date | null;
  createdAt: Date;
}

export interface TransferLike {
  _id: unknown;
  number: string;
  fromLocationId: unknown;
  toLocationId: unknown;
  items: ReadonlyArray<{ quantity: number; unitCost?: number | null }>;
  shippedAt?: Date | null;
}

export interface RegisterSessionLike {
  _id: unknown;
  number: string;
  locationId: unknown;
  status: string;
  closedAt?: Date | null;
  /** What the count found against what the drawer should hold, by tender. */
  closing?: { variance?: Record<string, number> | null } | null;
}

export interface CashEventLike {
  kind: string;
  amount: number;
  reason?: string | null;
  at: Date;
  requestId: string;
}

// ---------------------------------------------------------------------------
// Accounts the rules may name besides system keys
// ---------------------------------------------------------------------------

export interface PostingAccounts {
  /** A branch's cash (drawer and safe). */
  cash(locationId: string | null | undefined): AccountRef;
  /** Where a tender's money lands (cash, card, bank, manual; the balances are system liabilities). */
  tender(method: TenderKind, locationId: string | null | undefined): AccountRef;
  /** The default bank. */
  bank(): AccountRef;
}

export interface PostingContext {
  currency: string;
  accounts: PostingAccounts;
}

const sys = (systemKey: SystemAccountKey): AccountRef => ({ systemKey });

/** The accounts Settings → Accounting names, with the system accounts behind every gap. */
export function postingAccountsFrom(raw: AccountingSettings | unknown): PostingAccounts {
  const settings = normalizeAccountingSettings(raw);
  const cashByBranch = new Map(settings.branchCashAccounts.map((entry) => [entry.locationId, entry.accountId]));
  const bank = (): AccountRef =>
    settings.defaultBankAccountId ? { accountId: settings.defaultBankAccountId } : sys("bank");
  const cash = (locationId: string | null | undefined): AccountRef => {
    const id = locationId ? cashByBranch.get(String(locationId).toLowerCase()) : undefined;
    return id ? { accountId: id } : sys("cash_on_hand");
  };
  return {
    cash,
    bank,
    tender(method, locationId) {
      switch (method) {
        case "cash":
          return cash(locationId);
        case "card":
          return settings.tenderAccounts.card ? { accountId: settings.tenderAccounts.card } : bank();
        case "bank":
          return settings.tenderAccounts.bank ? { accountId: settings.tenderAccounts.bank } : bank();
        case "bkash":
        case "nagad":
          // A mobile wallet's money waits in its clearing account (1161, 1162) until the payout reaches the bank (a bKash sale
          // landed in Bank before). Journals already posted stay as they are.
          return sys(method === "bkash" ? "bkash_clearing" : "nagad_clearing");
        case "manual":
          // Not cash: the drawer never counts it (T1's tender kinds), so it waits in the bank by default.
          return settings.tenderAccounts.manual ? { accountId: settings.tenderAccounts.manual } : bank();
        case "store_credit":
          return sys("store_credit_payable");
        case "loyalty":
          return sys("loyalty_liability");
        case "gift_card":
          return sys("gift_card_liability");
        case "trade_in":
          // BT port wave 4 (posmic CG-44): the item traded in went into stock at its value: the tender is inventory's debit.
          return sys("inventory");
        case "installment":
          // BT port wave 4 (posmic CG3 W3-T1): the contract's receivable: the rest of the sale is owed on its schedule.
          return sys("installment_receivable");
        case "catering_advance":
          // Catering port (posmic D-806): the event's advance pays the final bill; its receipts' allocation moves it from customer advances (Dr advances / Cr AR).
          return sys("accounts_receivable");
        case "room_charge":
          // BT port wave 9 (posmic BT H2): a sale charged to a room waits in the bank; the hotel_money event moves it to the guest ledger.
          return bank();
        case "credit":
          return sys("accounts_receivable");
        default:
          // Rocket, a wallet outside the till's tender kinds (a hotel desk payment), waits in its own clearing account (1163);
          // any other kind outside them waits in the default bank, as card money does.
          return (method as string) === "rocket" ? sys("rocket_clearing") : bank();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

/** A journal as a rule computes it: `postJournal`'s input less who posted it. */
export interface JournalDraft {
  key: string;
  date: Date;
  source: { kind: JournalSourceKind; id?: string | null; ref?: string | null };
  memo?: string;
  locationId?: string | null;
  lines: JournalLineInput[];
}

const idOf = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

function line(
  account: AccountRef,
  side: "debit" | "credit",
  amount: number,
  extra: Omit<JournalLineInput, "account" | "debit" | "credit"> = {},
): JournalLineInput {
  return { account, [side]: amount, ...extra };
}

/** Drops lines that are 0 so a draft says only what moved. */
function nonZero(lines: JournalLineInput[]): JournalLineInput[] {
  return lines.filter((entry) => Number(entry.debit ?? 0) !== 0 || Number(entry.credit ?? 0) !== 0);
}

function draftOrNull(draft: JournalDraft): JournalDraft | null {
  const lines = nonZero(draft.lines);
  return lines.length >= 2 ? { ...draft, lines } : null;
}

// ---------------------------------------------------------------------------
// Sales: the decomposer the sale and its return both read
// ---------------------------------------------------------------------------

export type SaleLineLike = Pick<SaleLineDoc, "kind" | "qty" | "unitPrice" | "amount" | "saleDiscount" | "tax" | "unitCost">;

export interface SaleLineParts {
  /** unitPrice × qty: the line before any discount. */
  gross: number;
  /** Line discount + its share of the sale discount, for these units. */
  discount: number;
  /** gross − discount. */
  net: number;
  tax: number;
}

/**
 * The money of `qty` units of a sale line. The sale reads it at the line's
 * whole quantity; its return reads it at the returned quantity. Net and tax
 * per unit are T1's `returnLineMoney` exactly (the refund the customer got),
 * pinned equal by a test, so a return's journal reverses what its sale
 * booked for those units and no more.
 *
 * The net is the line's taxable base when it carries tax (after its own and
 * its share of the sale discount, net of tax): on a tax-inclusive sale the
 * stored `saleDiscount` still includes tax while `amount` does not, so
 * `amount - saleDiscount` would take the tax off twice.
 */
export function saleLineParts(line: SaleLineLike, qty: number, currency: string): SaleLineParts {
  const q = (value: number) => quantizeToCurrency(value, currency);
  if (!(line.qty > 0) || !(qty > 0)) return { gross: 0, discount: 0, net: 0, tax: 0 };
  const whole = Math.abs(qty - line.qty) < 1e-9;
  const gross = q(line.unitPrice * qty);
  const lineNet = line.tax ? line.tax.taxable : line.amount - (line.saleDiscount || 0);
  const net = whole ? q(lineNet) : q(Math.max(0, (lineNet / line.qty) * qty));
  const tax = whole ? q(line.tax?.tax ?? 0) : q(Math.max(0, ((line.tax?.tax ?? 0) / line.qty) * qty));
  return { gross, discount: q(gross - net), net, tax };
}

/** What a sale's tenders of one phase took, by tender. */
function tendersOf(sale: Pick<SaleLike, "tenders">, phase: "sale" | "balance"): SaleTenderLike[] {
  return sale.tenders.filter((tender) => (tender.kind ?? "sale") === phase && tender.amount > 0);
}

const isExchangeTender = (tender: SaleTenderLike) =>
  Boolean(tender.meta && typeof (tender.meta as { exchangeReturnId?: unknown }).exchangeReturnId === "string");

/** A tender's debit: the account its money landed in (an exchange spends the return's refund). */
function tenderLine(
  tender: SaleTenderLike,
  ctx: PostingContext,
  locationId: string,
  customerId: string | null,
): JournalLineInput {
  const account = isExchangeTender(tender) ? sys("customer_advances") : ctx.accounts.tender(tender.method, locationId);
  const holdsCustomer = ["store_credit", "credit", "loyalty", "installment"].includes(tender.method) || isExchangeTender(tender);
  return line(account, "debit", tender.amount, {
    locationId,
    memo: isExchangeTender(tender) ? "exchange" : tender.method,
    ...(holdsCustomer && customerId ? { partyType: "customer" as const, partyId: customerId } : {}),
  });
}

export interface SaleJournalOptions {
  /**
   * What the stock ledger moved each line out at (the sale's `StockMovement`s,
   * by line id; null when the branch's cost was unknown). Only those book cost
   * of goods, at that cost: a product kept off the ledger (a service, Track
   * stock off) put nothing into inventory to take out, and a cost the ledger
   * did not know (the line's catalogue fallback) never went into inventory
   * either. Absent: every stock-kind line at its snapshot (the pure tests).
   */
  stockCosts?: ReadonlyMap<string, number | null>;
}

function costLines(
  lines: Array<{ qty: number; unitCost: number | null | undefined }>,
  locationId: string,
  currency: string,
  direction: "out" | "back",
): JournalLineInput[] {
  const cost = quantizeToCurrency(
    lines
      // Absent ≠ 0: a line whose cost was never known books no cost at all.
      .filter((entry) => typeof entry.unitCost === "number" && Number.isFinite(entry.unitCost))
      .reduce((sum, entry) => sum + quantizeToCurrency(entry.unitCost! * entry.qty, currency), 0),
    currency,
  );
  if (cost === 0) return [];
  return direction === "out"
    ? [
        line(sys("cost_of_goods"), "debit", cost, { locationId }),
        line(sys("inventory"), "credit", cost, { locationId }),
      ]
    : [
        line(sys("inventory"), "debit", cost, { locationId }),
        line(sys("cost_of_goods"), "credit", cost, { locationId }),
      ];
}

/**
 * sale — the sale as it was rung up (its `sale`-phase tenders; balances
 * collected later are their own journals):
 *
 *   Dr each tender's account (cash, bank, store credit, points, gift card,
 *      the exchange's customer advance)        tender.amount
 *   Dr accounts_receivable (customer)          the due at the sale
 *   Dr discounts_given                         sale.discount
 *   Cr sales_revenue                           subtotal less gift card lines
 *   Cr gift_card_liability                     the gift card lines (never revenue, never taxed)
 *   Cr output_tax_payable                      sale.tax
 *   Cr / Dr rounding_difference                the cash rounding (+ paid over, − under)
 *   Dr cost_of_goods / Cr inventory            Σ unitCost × qty of the lines that moved stock
 */
export function saleJournal(sale: SaleLike, ctx: PostingContext, options: SaleJournalOptions = {}): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(sale.locationId);
  const customerId = idOf(sale.customerId);
  const tenders = tendersOf(sale, "sale");
  const paidAtSale = q(tenders.reduce((sum, tender) => sum + tender.amount, 0));
  const dueAtSale = q(sale.total - paidAtSale);
  const giftCards = q(
    sale.lines
      .filter((entry) => entry.kind === "gift_card")
      .reduce((sum, entry) => sum + saleLineParts(entry, entry.qty, ctx.currency).net, 0),
  );
  const giftGross = q(
    sale.lines
      .filter((entry) => entry.kind === "gift_card")
      .reduce((sum, entry) => sum + saleLineParts(entry, entry.qty, ctx.currency).gross, 0),
  );
  // Each part was rounded where it was computed (a percent discount to cents in a currency
  // without them, an inclusive line's tax): what is left of the total over them is a
  // rounding difference, as long as it stays within a minor unit a line.
  const minor = 10 ** -currencyMinorUnitExponent(ctx.currency);
  const residue = q(sale.total - (q(sale.subtotal) - q(sale.discount) + q(sale.tax) + q(sale.rounding?.adjustment ?? 0)));
  const absorbed = Math.abs(residue) <= minor * (sale.lines.length + 1) + 1e-9 ? residue : 0;
  const rounding = q((sale.rounding?.adjustment ?? 0) + absorbed);
  const ar = customerId ? { partyType: "customer" as const, partyId: customerId } : {};
  const costOf = (entry: SaleLineDoc) =>
    options.stockCosts ? (options.stockCosts.get(String(entry._id)) ?? null) : entry.kind === "stock" ? entry.unitCost : null;

  return draftOrNull({
    key: journalKey("sale", sale._id),
    date: new Date(sale.soldAt),
    source: { kind: "sale", id: String(sale._id), ref: sale.number },
    memo: `${sale.channel === "pos" ? "Sale" : "Invoice"} ${sale.number}`,
    locationId,
    lines: nonZero([
      ...tenders.map((tender) => tenderLine(tender, ctx, locationId, customerId)),
      line(sys("accounts_receivable"), "debit", dueAtSale, { locationId, memo: sale.dueKind ?? "due", ...ar }),
      line(sys("discounts_given"), "debit", q(sale.discount - (giftGross - giftCards)), { locationId }),
      line(sys("sales_revenue"), "credit", q(sale.subtotal - giftGross), { locationId }),
      line(sys("gift_card_liability"), "credit", giftCards, { locationId, memo: "gift cards sold" }),
      line(sys("output_tax_payable"), "credit", q(sale.tax), { locationId }),
      line(sys("rounding_difference"), "credit", rounding, { locationId }),
      ...costLines(
        sale.lines.map((entry) => ({ qty: entry.qty, unitCost: costOf(entry) })),
        locationId,
        ctx.currency,
        "out",
      ),
    ]),
  });
}

/**
 * sale (a deposit's balance collected) — one journal per payment (its
 * request key), dated when it was taken:
 *
 *   Dr each tender's account   /   Cr accounts_receivable (customer)
 */
export function balanceCollectionJournals(sale: SaleLike, ctx: PostingContext): JournalDraft[] {
  const locationId = String(sale.locationId);
  const customerId = idOf(sale.customerId);
  const groups = new Map<string, SaleTenderLike[]>();
  for (const tender of tendersOf(sale, "balance")) {
    const request = tender.requestId ?? new Date(tender.collectedAt).toISOString();
    groups.set(request, [...(groups.get(request) ?? []), tender]);
  }
  return [...groups.entries()].map(([requestId, tenders]) => {
    const total = quantizeToCurrency(tenders.reduce((sum, tender) => sum + tender.amount, 0), ctx.currency);
    return {
      key: journalKey("sale", sale._id, "balance", requestId),
      date: new Date(tenders[0]!.collectedAt),
      source: { kind: "sale" as const, id: String(sale._id), ref: sale.number },
      memo: `Balance of ${sale.number}`,
      locationId,
      lines: nonZero([
        ...tenders.map((tender) => tenderLine(tender, ctx, locationId, customerId)),
        line(sys("accounts_receivable"), "credit", total, {
          locationId,
          ...(customerId ? { partyType: "customer" as const, partyId: customerId } : {}),
        }),
      ]),
    };
  });
}

/**
 * sale_return — goods taken back against a sale, reading the sale's lines
 * through `saleLineParts` at the returned quantities:
 *
 *   Dr sales_returns               gross of the goods back
 *   Cr discounts_given             their discount share
 *   Dr gift_card_liability         a gift card line taken back (the card is voided)
 *   Dr output_tax_payable          the tax refunded
 *   Cr accounts_receivable         what came off the customer's due (credit first)
 *   Cr each balance's liability    store credit / gift card / points given back first (L1)
 *   Cr the refund's account        what went out: cash (drawer), card, bank, manual,
 *                                  store credit (a new lot), or an exchange
 *                                  (customer_advances, spent by the next sale)
 *   Dr inventory / Cr cost_of_goods  restocked units at the sale's cost snapshot
 *                                  (damaged units stay out: the loss stays in cost)
 */
/**
 * sale_return's exchange settlement (Q1) — exchange credit no sale spent,
 * settled by hand out of customer_advances, where the return put it:
 *
 *   store credit:  Dr customer_advances / Cr store_credit_payable (the customer)
 *   cash:          Dr customer_advances / Cr the branch's cash (the drawer it left)
 *
 * The store credit lot and the drawer's `refund` event post nothing of their
 * own: this journal carries them, as the return's carries its refund.
 */
export function exchangeSettlementJournal(
  saleReturn: Pick<SaleReturnLike, "_id" | "number" | "locationId">,
  settlement: ExchangeSettlementLike,
  customerId: string | null,
  ctx: PostingContext,
): JournalDraft | null {
  const amount = quantizeToCurrency(settlement.amount, ctx.currency);
  const locationId = String(saleReturn.locationId);
  const party = customerId ? { partyType: "customer" as const, partyId: customerId } : {};
  return draftOrNull({
    key: journalKey("sale_return", saleReturn._id, "exchange", settlement._id),
    date: new Date(settlement.at),
    source: { kind: "sale_return", id: String(saleReturn._id), ref: saleReturn.number },
    memo: `Exchange credit of ${saleReturn.number} ${settlement.kind === "cash" ? "paid out in cash" : "turned into store credit"}`,
    locationId,
    lines: [
      line(sys("customer_advances"), "debit", amount, { locationId, ...party }),
      settlement.kind === "cash"
        ? line(ctx.accounts.cash(locationId), "credit", amount, { locationId })
        : line(sys("store_credit_payable"), "credit", amount, { locationId, ...party }),
    ],
  });
}

export interface SaleReturnJournalOptions {
  /**
   * The cost each sale line's units booked when they left (the sale's stock
   * movements; null when unknown). Restocked units come back at it, and only
   * when the sale booked one: a line that never took cost out gives none back.
   * Absent: each returned line's snapshot (the pure tests).
   */
  soldCosts?: ReadonlyMap<string, number | null>;
}

export function saleReturnJournal(
  saleReturn: SaleReturnLike,
  sale: Pick<SaleLike, "customerId" | "lines">,
  ctx: PostingContext,
  options: SaleReturnJournalOptions = {},
): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(saleReturn.locationId);
  const customerId = idOf(saleReturn.customerId ?? sale.customerId);
  const party = customerId ? { partyType: "customer" as const, partyId: customerId } : {};
  const saleLines = new Map(sale.lines.map((entry) => [String(entry._id), entry]));

  let goodsGross = 0;
  let goodsNet = 0;
  let giftCards = 0;
  for (const returned of saleReturn.lines) {
    const saleLine = saleLines.get(String(returned.saleLineId));
    // The return's own line is what was refunded; the sale line splits it into gross and discount.
    const parts = saleLine
      ? saleLineParts(saleLine, returned.qty, ctx.currency)
      : { gross: returned.amount, net: returned.amount };
    if (returned.kind === "gift_card") {
      giftCards += returned.amount;
    } else {
      goodsGross += parts.gross;
      goodsNet += returned.amount;
    }
  }
  const tax = q(saleReturn.lines.reduce((sum, entry) => sum + entry.tax, 0));
  const balances = saleReturn.refund.balances ?? [];
  const toBalances = q(balances.reduce((sum, entry) => sum + entry.amount, 0));
  const paidOut = q(saleReturn.refund.amount);
  const dueReduced = q(saleReturn.total - paidOut - toBalances);
  const balanceAccount: Record<string, SystemAccountKey> = {
    store_credit: "store_credit_payable",
    gift_card: "gift_card_liability",
    loyalty: "loyalty_liability",
  };
  const refundAccount: AccountRef =
    saleReturn.refund.method === "exchange"
      ? sys("customer_advances")
      : saleReturn.refund.method === "store_credit"
        ? sys("store_credit_payable")
        : ctx.accounts.tender(saleReturn.refund.method, locationId);
  const refundHoldsCustomer = saleReturn.refund.method === "store_credit" || saleReturn.refund.method === "exchange";

  return draftOrNull({
    key: journalKey("sale_return", saleReturn._id),
    date: new Date(saleReturn.returnedAt),
    source: { kind: "sale_return", id: String(saleReturn._id), ref: saleReturn.number },
    memo: `Return ${saleReturn.number} of ${saleReturn.saleNumber}`,
    locationId,
    lines: nonZero([
      line(sys("sales_returns"), "debit", q(goodsGross), { locationId }),
      line(sys("discounts_given"), "credit", q(goodsGross - goodsNet), { locationId }),
      line(sys("gift_card_liability"), "debit", q(giftCards), { locationId, memo: "gift cards taken back" }),
      line(sys("output_tax_payable"), "debit", tax, { locationId }),
      line(sys("accounts_receivable"), "credit", dueReduced, { locationId, ...party }),
      ...balances.map((entry) =>
        line(sys(balanceAccount[entry.method]!), "credit", entry.amount, {
          locationId,
          memo: entry.method,
          ...(entry.method === "store_credit" ? party : {}),
        }),
      ),
      line(refundAccount, "credit", paidOut, {
        locationId,
        memo: saleReturn.refund.method,
        ...(refundHoldsCustomer ? party : {}),
      }),
      ...costLines(
        saleReturn.lines
          .filter((entry) => entry.restocked)
          .map((entry) => ({
            qty: entry.qty,
            unitCost: options.soldCosts ? (options.soldCosts.get(String(entry.saleLineId)) ?? null) : entry.unitCost,
          })),
        locationId,
        ctx.currency,
        "back",
      ),
    ]),
  });
}

// ---------------------------------------------------------------------------
// Loyalty, gift cards, store credit: only the events with no sale behind them
// ---------------------------------------------------------------------------

/**
 * loyalty_earn / loyalty_reverse / loyalty_adjust / loyalty_expire — points
 * as a liability at their redemption value:
 *
 *   earn, adjust +:                       Dr loyalty_expense   / Cr loyalty_liability
 *   reverse of an earn, adjust −, expire: Dr loyalty_liability / Cr loyalty_expense
 *
 * An expiry (CRM 2 P32) books as an adjustment taking points off: the cost
 * booked when they were given comes back.
 *
 * A redemption (`redeem`) and a redemption given back (`reverse` of a
 * redeem) are the sale's, void's or return's own tender lines: null here.
 */
export function loyaltyJournal(row: LoyaltyTransactionLike, ctx: PostingContext): JournalDraft | null {
  if (row.kind === "redeem") return null;
  if (row.kind === "reverse" && row.reverses === "redeem") return null;
  const value = quantizeToCurrency(Math.abs(row.value), ctx.currency);
  if (value === 0) return null;
  const grows = row.kind === "earn" || (row.kind === "adjust" && row.points > 0);
  const locationId = idOf(row.locationId);
  const party = { partyType: "customer" as const, partyId: String(row.customerId) };
  return draftOrNull({
    key: journalKey("loyalty", row._id),
    date: new Date(row.at),
    source: { kind: "loyalty", id: String(row._id), ref: row.saleNumber ?? row.returnNumber ?? null },
    memo: `Loyalty points ${row.kind}${row.reason ? `: ${row.reason}` : ""}`,
    locationId,
    lines: grows
      ? [
          line(sys("loyalty_expense"), "debit", value, { locationId }),
          line(sys("loyalty_liability"), "credit", value, { locationId, ...party }),
        ]
      : [
          line(sys("loyalty_liability"), "debit", value, { locationId, ...party }),
          line(sys("loyalty_expense"), "credit", value, { locationId }),
        ],
  });
}

/**
 * gift_card_void (by hand: a lost or stolen card) — the balance leaves the
 * liability to the buyer's store credit, or, with nobody to give it to, to
 * income (owner, 2026-10-12):
 *
 *   Dr gift_card_liability / Cr store_credit_payable (customer)   or   Cr other_income
 *
 * gift_card_issue from the back office (R6: a promotion, compensation —
 * nothing paid for it):
 *
 *   Dr gift_card_giveaway / Cr gift_card_liability
 *
 * gift_card_expire (R7, breakage, only while Settings → Gift cards books it)
 * — what an expired card still held stops being owed:
 *
 *   Dr gift_card_liability / Cr gift_card_breakage
 *
 * gift_card_issue, gift_card_reload, gift_card_redeem, a redemption given
 * back and a card taken back by its sale's void or return are part of the
 * sale's, void's or return's journal, and an imported card is its batch's
 * (`giftCardImportJournal`): null here.
 */
export function giftCardJournal(
  txn: GiftCardTransactionLike,
  card: { customerId?: unknown; issuePurpose?: string | null },
  ctx: PostingContext,
): JournalDraft | null {
  if (txn.kind === "issue" && txn.source === "backoffice" && !txn.saleId) {
    const value = quantizeToCurrency(txn.amount, ctx.currency);
    const at = idOf(txn.locationId);
    return draftOrNull({
      key: journalKey("gift_card", txn._id),
      date: new Date(txn.at),
      source: { kind: "gift_card", id: String(txn.giftCardId), ref: txn.cardNumber },
      memo: `Gift card ${txn.cardNumber} issued${card.issuePurpose ? ` (${card.issuePurpose})` : ""}`,
      locationId: at,
      lines: [
        line(sys("gift_card_giveaway"), "debit", value, { locationId: at }),
        line(sys("gift_card_liability"), "credit", value, { locationId: at }),
      ],
    });
  }
  if (txn.saleId || txn.returnId) return null;
  const amount = quantizeToCurrency(txn.amount, ctx.currency);
  const locationId = idOf(txn.locationId);
  if (txn.kind === "expire") {
    return draftOrNull({
      key: journalKey("gift_card", txn._id),
      date: new Date(txn.at),
      source: { kind: "gift_card", id: String(txn.giftCardId), ref: txn.cardNumber },
      memo: `Gift card ${txn.cardNumber} expired: breakage`,
      locationId,
      lines: [
        line(sys("gift_card_liability"), "debit", amount, { locationId }),
        line(sys("gift_card_breakage"), "credit", amount, { locationId }),
      ],
    });
  }
  if (txn.kind !== "void") return null;
  // R12 (G14): the void row says whose store credit took the balance (null: income), as the
  // void decided in its transaction; a void written before it reads the card's customer.
  const customerId = idOf(txn.storeCreditCustomerId !== undefined ? txn.storeCreditCustomerId : card.customerId);
  return draftOrNull({
    key: journalKey("gift_card", txn._id),
    date: new Date(txn.at),
    source: { kind: "gift_card", id: String(txn.giftCardId), ref: txn.cardNumber },
    memo: `Gift card ${txn.cardNumber} voided`,
    locationId,
    lines: [
      line(sys("gift_card_liability"), "debit", amount, { locationId }),
      customerId
        ? line(sys("store_credit_payable"), "credit", amount, { locationId, partyType: "customer", partyId: customerId })
        : line(sys("other_income"), "credit", amount, { locationId, memo: "voided gift card, no buyer" }),
    ],
  });
}

/**
 * gift_card_import (R6) — cards the business already owed before posify, one
 * journal per import batch (`batchId`, the rows keyed `import:<batchId>:<row>`):
 * an opening balance, as a customer's opening due or store credit is.
 *
 *   Dr opening_balance_equity / Cr gift_card_liability      at Σ the batch's cards
 */
export function giftCardImportJournal(
  batchId: string,
  rows: ReadonlyArray<Pick<GiftCardTransactionLike, "amount" | "at" | "kind">>,
  ctx: PostingContext,
): JournalDraft | null {
  const issued = rows.filter((row) => row.kind === "issue");
  if (issued.length === 0) return null;
  const total = quantizeToCurrency(
    issued.reduce((sum, row) => sum + quantizeToCurrency(row.amount, ctx.currency), 0),
    ctx.currency,
  );
  return draftOrNull({
    key: journalKey("gift_card_import", batchId),
    date: new Date(Math.min(...issued.map((row) => new Date(row.at).getTime()))),
    source: { kind: "gift_card", id: null, ref: `import ${batchId}`.slice(0, 60) },
    memo: `Gift cards imported (${issued.length})`,
    locationId: null,
    lines: [
      line(sys("opening_balance_equity"), "debit", total, { locationId: null }),
      line(sys("gift_card_liability"), "credit", total, { locationId: null, memo: "imported gift cards" }),
    ],
  });
}

/**
 * store_credit — credit given or taken with no sale behind it:
 *
 *   goodwill issued:           Dr goodwill_expense       / Cr store_credit_payable
 *   opening balance (G2):      Dr opening_balance_equity / Cr store_credit_payable
 *   taken off by hand:         Dr store_credit_payable   / Cr goodwill_expense
 *   expired:                   Dr store_credit_payable   / Cr other_income
 *
 * A refund to store credit, credit given back by a void or return, credit
 * spent on a sale and a voided gift card's transfer are inside the return's,
 * void's, sale's and the card's own journals: null here.
 */
export function storeCreditJournal(txn: StoreCreditTransactionLike, ctx: PostingContext): JournalDraft | null {
  const amount = quantizeToCurrency(txn.amount, ctx.currency);
  const locationId = idOf(txn.locationId);
  const party = { partyType: "customer" as const, partyId: String(txn.customerId) };
  let lines: JournalLineInput[] | null = null;
  if (txn.type === "issue" && txn.source === "goodwill") {
    lines = [
      line(sys("goodwill_expense"), "debit", amount, { locationId }),
      line(sys("store_credit_payable"), "credit", amount, { locationId, ...party }),
    ];
  } else if (txn.type === "issue" && txn.source === "opening_balance") {
    lines = [
      line(sys("opening_balance_equity"), "debit", amount, { locationId }),
      line(sys("store_credit_payable"), "credit", amount, { locationId, ...party }),
    ];
  } else if (txn.type === "redeem" && txn.source === "adjustment") {
    lines = [
      line(sys("store_credit_payable"), "debit", amount, { locationId, ...party }),
      line(sys("goodwill_expense"), "credit", amount, { locationId }),
    ];
  } else if (txn.type === "expire") {
    lines = [
      line(sys("store_credit_payable"), "debit", amount, { locationId, ...party }),
      line(sys("other_income"), "credit", amount, { locationId, memo: "store credit expired" }),
    ];
  }
  if (!lines) return null;
  return draftOrNull({
    key: journalKey("store_credit", txn._id),
    date: new Date(txn.createdAt),
    source: { kind: "store_credit", id: String(txn._id), ref: null },
    memo: `Store credit ${txn.type === "issue" ? `given (${txn.source})` : txn.type === "expire" ? "expired" : "taken off"}`,
    locationId,
    lines,
  });
}

// ---------------------------------------------------------------------------
// Purchasing (D-E9): the documents' own stored amounts, which P1 computed once
// per line and a return reads back from the bill lines
// ---------------------------------------------------------------------------

/**
 * grn — goods in, not billed yet:
 *
 *   Dr inventory / Cr goods_received_not_billed (supplier)   Σ quantity × unitCost (net of tax)
 */
export function goodsReceiptJournal(grn: GoodsReceiptLike, ctx: PostingContext): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(grn.locationId);
  const value = q(grn.lines.reduce((sum, entry) => sum + q(entry.quantity * entry.unitCost), 0));
  const party = { partyType: "supplier" as const, partyId: String(grn.supplierId) };
  return draftOrNull({
    key: journalKey("goods_receipt", grn._id),
    date: new Date(grn.receivedAt),
    source: { kind: "goods_receipt", id: String(grn._id), ref: grn.number },
    memo: `Goods received ${grn.number} from ${grn.supplierName}`,
    locationId,
    lines: [
      line(sys("inventory"), "debit", value, { locationId }),
      line(sys("goods_received_not_billed"), "credit", value, { locationId, ...party }),
    ],
  });
}

/**
 * grn reversed — a receipt entered by mistake, undone; its units left stock
 * at what they were worth there (the branch's average), not at the receipt's
 * cost, so the difference goes to price variance:
 *
 *   Dr goods_received_not_billed (supplier)   what the receipt put there (Σ quantity × unitCost)
 *   Cr inventory                              what its units were worth in stock as they left
 *   Dr / Cr purchase_price_variance           the difference
 */
export function goodsReceiptReversalJournal(grn: GoodsReceiptLike, ctx: PostingContext): JournalDraft | null {
  if (grn.status !== "reversed") return null;
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(grn.locationId);
  const value = q(grn.lines.reduce((sum, entry) => sum + q(entry.quantity * entry.unitCost), 0));
  const stockValue = q(
    typeof grn.reversedStockValue === "number"
      ? grn.reversedStockValue
      : grn.lines.reduce((sum, entry) => sum + q(entry.quantity * (entry.reversedUnitCost ?? entry.unitCost)), 0),
  );
  return draftOrNull({
    key: journalKey("goods_receipt", grn._id, "reversal"),
    date: new Date(grn.reversedAt ?? grn.updatedAt),
    source: { kind: "goods_receipt", id: String(grn._id), ref: grn.number },
    memo: `Goods receipt ${grn.number} reversed${grn.reversalReason ? `: ${grn.reversalReason}` : ""}`,
    locationId,
    lines: [
      line(sys("goods_received_not_billed"), "debit", value, { locationId, partyType: "supplier", partyId: String(grn.supplierId) }),
      line(sys("inventory"), "credit", stockValue, { locationId }),
      line(sys("purchase_price_variance"), "credit", q(value - stockValue), { locationId }),
    ],
  });
}

/**
 * bill — the supplier's invoice:
 *
 *   Dr goods_received_not_billed   goods lines at the receipt's cost (taxable − variance)
 *   Dr / Cr purchase_price_variance  each goods line's variance (owner's answer 2)
 *   Dr operating_expense           charge lines (net of tax)
 *   Dr input_tax_receivable        the bill's tax
 *   Cr accounts_payable (supplier) the bill's total
 *
 * A reverse-charge bill (G17): the supplier charged no tax and the business
 * accounts for it — the same input tax, and the same amount as output tax:
 *
 *   Cr output_tax_payable          the bill's tax (its total leaves it out)
 */
export function supplierBillJournal(bill: SupplierBillLike, ctx: PostingContext): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(bill.locationId);
  const party = { partyType: "supplier" as const, partyId: String(bill.supplierId) };
  const goods = bill.lines.filter((entry) => entry.kind === "goods");
  const charges = bill.lines.filter((entry) => entry.kind !== "goods");
  const variance = q(goods.reduce((sum, entry) => sum + (entry.variance ?? 0), 0));
  const atReceiptCost = q(goods.reduce((sum, entry) => sum + entry.taxable, 0) - variance);
  const chargeValue = q(charges.reduce((sum, entry) => sum + entry.taxable, 0));
  const tax = q(bill.lines.reduce((sum, entry) => sum + entry.taxAmount, 0));
  return draftOrNull({
    key: journalKey("supplier_bill", bill._id),
    date: new Date(bill.billDate),
    source: { kind: "supplier_bill", id: String(bill._id), ref: bill.number },
    memo: `Bill ${bill.number} from ${bill.supplierName}${bill.supplierReference ? ` (${bill.supplierReference})` : ""}`,
    locationId,
    lines: [
      line(sys("goods_received_not_billed"), "debit", atReceiptCost, { locationId, ...party }),
      line(sys("purchase_price_variance"), "debit", variance, { locationId }),
      line(sys("operating_expense"), "debit", chargeValue, { locationId, memo: "bill charges" }),
      line(sys("input_tax_receivable"), "debit", tax, { locationId }),
      line(sys("accounts_payable"), "credit", q(bill.total), { locationId, ...party }),
      line(sys("output_tax_payable"), "credit", bill.reverseCharge ? tax : 0, { locationId, memo: "reverse charge" }),
    ],
  });
}

/**
 * purchase_return — a debit note:
 *
 *   Cr inventory                   the units at what they were worth in stock (the branch's average)
 *   Dr goods_received_not_billed   the unbilled units at the receipt's cost
 *   Dr accounts_payable (supplier) the billed units' price and tax (payableCredit)
 *   Cr input_tax_receivable        that tax, reclaimed no more
 *   Dr / Cr purchase_price_variance  what the supplier credits beyond (or below) the stock value
 *
 * Units billed on a reverse-charge bill (G17) take back its output tax too,
 * and the supplier credits their price only:
 *
 *   Dr output_tax_payable          reverseChargeTax (payableCredit leaves it out)
 */
export function purchaseReturnJournal(ret: PurchaseReturnLike, ctx: PostingContext): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(ret.locationId);
  const party = { partyType: "supplier" as const, partyId: String(ret.supplierId) };
  const stockValue = q(
    ret.lines.reduce((sum, entry) => sum + q(entry.quantity * (entry.stockUnitCost ?? entry.unitCost)), 0),
  );
  const unbilled = q(ret.unbilledValue);
  const billedTaxable = q(ret.billedTaxable);
  const billedTax = q(ret.billedTax);
  const reverseChargeTax = q(Number(ret.reverseChargeTax) || 0);
  const variance = q(unbilled + billedTaxable - stockValue);
  return draftOrNull({
    key: journalKey("purchase_return", ret._id),
    date: new Date(ret.returnedAt),
    source: { kind: "purchase_return", id: String(ret._id), ref: ret.number },
    memo: `Return ${ret.number} to ${ret.supplierName}`,
    locationId,
    lines: [
      line(sys("goods_received_not_billed"), "debit", unbilled, { locationId, ...party }),
      line(sys("accounts_payable"), "debit", q(billedTaxable + billedTax - reverseChargeTax), { locationId, ...party }),
      line(sys("output_tax_payable"), "debit", reverseChargeTax, { locationId, memo: "reverse charge" }),
      line(sys("inventory"), "credit", stockValue, { locationId }),
      line(sys("input_tax_receivable"), "credit", billedTax, { locationId }),
      line(sys("purchase_price_variance"), "credit", variance, { locationId }),
    ],
  });
}

/**
 * purchase_return credit taken off a bill later (each batch of
 * `applyPurchaseReturnCredit`): the return lowered the supplier's payable at
 * its own branch, so a bill at another branch moves it there:
 *
 *   Dr accounts_payable (supplier, the bill's branch) / Cr accounts_payable (supplier, the return's branch)
 *
 * A bill at the return's own branch moves nothing (no journal).
 */
export function purchaseReturnCreditJournals(ret: PurchaseReturnLike, ctx: PostingContext): JournalDraft[] {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(ret.locationId);
  const party = { partyType: "supplier" as const, partyId: String(ret.supplierId) };
  const batches = new Map<string, PurchaseReturnApplicationLike[]>();
  for (const row of ret.appliedToBills ?? []) {
    if (!row.batch || row.batch === "return") continue;
    if (!row.locationId || String(row.locationId) === locationId) continue;
    batches.set(row.batch, [...(batches.get(row.batch) ?? []), row]);
  }
  return [...batches.entries()]
    .map(([batch, rows]) =>
      draftOrNull({
        key: journalKey("purchase_return", ret._id, "apply", batch),
        date: new Date(rows[0]!.at ?? ret.updatedAt),
        source: { kind: "purchase_return", id: String(ret._id), ref: ret.number },
        memo: `Credit of ${ret.number} taken off bills at another branch`,
        locationId,
        lines: [
          ...rows.map((row) => line(sys("accounts_payable"), "debit", q(row.amount), { locationId: String(row.locationId), memo: row.billNumber, ...party })),
          line(sys("accounts_payable"), "credit", q(rows.reduce((sum, row) => sum + q(row.amount), 0)), { locationId, memo: "return credit", ...party }),
        ],
      }),
    )
    .filter((draft): draft is JournalDraft => Boolean(draft));
}

/**
 * supplier refund — money a supplier paid back into a cash or bank account:
 *
 *   Dr the account it came into / Cr accounts_payable (supplier)     a purchase return's credit
 *   Dr the account it came into / Cr supplier_advances (supplier)    a payment's advance
 *
 * One journal per refund, keyed by it. A branch's cash it came into sits at
 * that cash's own branch (`accountLocationId`, Money review gap 2); a refund
 * recorded before stays at the document's branch.
 */
export function supplierRefundJournal(
  parent: { _id: unknown; number: string; supplierId: unknown; supplierName: string; locationId: unknown },
  refund: SupplierRefundLike,
  from: "return" | "advance",
  ctx: PostingContext,
): JournalDraft | null {
  const amount = quantizeToCurrency(refund.amount, ctx.currency);
  const locationId = String(parent.locationId);
  const kind = from === "return" ? ("purchase_return" as const) : ("supplier_payment" as const);
  return draftOrNull({
    key: journalKey(kind, String(parent._id), "refund", String(refund._id)),
    date: new Date(refund.at),
    source: { kind, id: String(parent._id), ref: parent.number },
    memo: `${from === "return" ? "Return credit" : "Advance"} of ${parent.number} paid back by ${parent.supplierName}`,
    locationId,
    lines: [
      line({ accountId: String(refund.accountId) }, "debit", amount, {
        locationId: idOf(refund.accountLocationId) ?? locationId,
        ...(refund.method ? { memo: refund.method } : {}),
      }),
      line(sys(from === "return" ? "accounts_payable" : "supplier_advances"), "credit", amount, {
        locationId,
        partyType: "supplier",
        partyId: String(parent.supplierId),
      }),
    ],
  });
}

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

/**
 * stock_adjustment, stock_count — units found or lost at a branch, at the
 * value the ledger moved them at (lines with an unknown cost book nothing):
 *
 *   gain: Dr inventory / Cr inventory_adjustment
 *   loss: Dr inventory_adjustment / Cr inventory
 *
 * One journal per applied adjustment, keyed by it, whichever way it was
 * reached (by hand, a count's approval, a transfer's rejected units): a
 * count is posted under `stock_count` with the count as its source.
 */
export function stockAdjustmentJournal(adjustment: StockAdjustmentLike, ctx: PostingContext): JournalDraft | null {
  if (adjustment.status !== "applied") return null;
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(adjustment.locationId);
  let gain = 0;
  let loss = 0;
  for (const entry of adjustment.lines) {
    if (typeof entry.unitCost !== "number" || !Number.isFinite(entry.unitCost)) continue;
    const value = q(entry.qtyChange * entry.unitCost);
    if (value > 0) gain += value;
    else loss -= value;
  }
  gain = q(gain);
  loss = q(loss);
  const isCount = adjustment.source?.kind === "stock_count" || adjustment.movementKind === "count";
  // BT Catering C3 (D-807, Q5): a catering production run's adjustments post against catering_food_cost.
  const offset = sys(adjustment.source?.kind === "catering_production" ? "catering_food_cost" : "inventory_adjustment");
  const source = isCount
    ? { kind: "stock_count" as const, id: idOf(adjustment.source?.id) ?? String(adjustment._id), ref: adjustment.source?.number ?? adjustment.number }
    : { kind: "stock_adjustment" as const, id: String(adjustment._id), ref: adjustment.number };
  return draftOrNull({
    key: journalKey("stock_adjustment", adjustment._id),
    date: new Date(adjustment.appliedAt ?? adjustment.decidedAt ?? adjustment.createdAt),
    source,
    memo: `${isCount ? "Stock count" : "Stock adjustment"} ${adjustment.number} (${adjustment.reason})`,
    locationId,
    lines: [
      line(sys("inventory"), "debit", gain, { locationId, memo: "units found" }),
      line(offset, "credit", gain, { locationId }),
      line(offset, "debit", loss, { locationId }),
      line(sys("inventory"), "credit", loss, { locationId, memo: "units lost" }),
    ],
  });
}

export interface OpeningStockMovement {
  locationId: unknown;
  qty: number;
  unitCost?: number | null;
  at: Date;
}

/**
 * opening_stock — stock a business had before it started here is capital,
 * not this period's purchases:
 *
 *   Dr inventory / Cr opening_balance_equity   Σ qty × unitCost per branch
 *
 * Units imported with no cost book nothing (absent ≠ 0); valuation reports
 * them apart. One journal per import (`importKey`: the ledger key's hash).
 */
export function openingStockJournal(
  importKey: string,
  movements: readonly OpeningStockMovement[],
  ctx: PostingContext,
  ref?: string | null,
): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const byBranch = new Map<string, number>();
  for (const movement of movements) {
    if (typeof movement.unitCost !== "number" || !Number.isFinite(movement.unitCost)) continue;
    const branch = String(movement.locationId);
    byBranch.set(branch, q((byBranch.get(branch) ?? 0) + q(movement.qty * movement.unitCost)));
  }
  if (movements.length === 0) return null;
  const branches = [...byBranch.keys()];
  return draftOrNull({
    key: journalKey("opening_stock", importKey),
    date: new Date(Math.min(...movements.map((movement) => new Date(movement.at).getTime()))),
    source: { kind: "opening_stock", id: null, ref: ref ?? null },
    memo: "Opening stock",
    locationId: branches.length === 1 ? branches[0]! : null,
    lines: branches.flatMap((locationId) => [
      line(sys("inventory"), "debit", byBranch.get(locationId)!, { locationId }),
      line(sys("opening_balance_equity"), "credit", byBranch.get(locationId)!, { locationId }),
    ]),
  });
}

/**
 * transfer — the stock's value moves branch to branch when it ships (gap 6):
 *
 *   Dr inventory (the receiving branch)   what the units cost as they left
 *   Cr inventory (the sending branch)
 *
 * so each branch's inventory is its shelves plus what is on its way to it,
 * and the journal writer adds the inter-branch lines (the sender is owed, the
 * receiver owes). The business's inventory does not change. Receiving posts
 * nothing more; units rejected on arrival are a `transfer_rejected` stock
 * adjustment at the receiver and post as one. A cancel in transit reverses
 * this (post-events plans it). Units without a known cost move no value.
 */
export function transferJournal(
  transfer: TransferLike,
  ctx: PostingContext,
): JournalDraft | null {
  if (!transfer.shippedAt) return null;
  const value = quantizeToCurrency(
    transfer.items.reduce((sum, item) => (typeof item.unitCost === "number" && Number.isFinite(item.unitCost) ? sum + item.quantity * item.unitCost : sum), 0),
    ctx.currency,
  );
  const from = String(transfer.fromLocationId);
  const to = String(transfer.toLocationId);
  if (from === to) return null;
  return draftOrNull({
    key: journalKey("transfer", String(transfer._id)),
    date: new Date(transfer.shippedAt),
    source: { kind: "transfer", id: String(transfer._id), ref: transfer.number },
    memo: `Transfer ${transfer.number}`,
    locationId: null,
    lines: [line(sys("inventory"), "debit", value, { locationId: to, memo: "transfer in" }), line(sys("inventory"), "credit", value, { locationId: from, memo: "transfer out" })],
  });
}

// ---------------------------------------------------------------------------
// Registers
// ---------------------------------------------------------------------------

/**
 * register_cash_event — cash put into or taken out of a till's drawer, held
 * in `cash_in_transit` until it is banked, spent (an expense) or put back:
 *
 *   in:  Dr the branch's cash / Cr cash_in_transit
 *   out: Dr cash_in_transit   / Cr the branch's cash
 *
 * A refund is its return's (or void's) and a no-sale moves nothing: null.
 */
export function cashEventJournal(
  session: Pick<RegisterSessionLike, "_id" | "number" | "locationId">,
  event: CashEventLike,
  ctx: PostingContext,
): JournalDraft | null {
  if (event.kind !== "in" && event.kind !== "out") return null;
  const amount = quantizeToCurrency(event.amount, ctx.currency);
  const locationId = String(session.locationId);
  const cash = ctx.accounts.cash(locationId);
  const memo = `Cash ${event.kind} (${session.number})${event.reason ? `: ${event.reason}` : ""}`;
  return draftOrNull({
    key: journalKey("register_session", session._id, "cash", event.requestId),
    date: new Date(event.at),
    source: { kind: "register_session", id: String(session._id), ref: session.number },
    memo,
    locationId,
    lines:
      event.kind === "in"
        ? [line(cash, "debit", amount, { locationId }), line(sys("cash_in_transit"), "credit", amount, { locationId })]
        : [line(sys("cash_in_transit"), "debit", amount, { locationId }), line(cash, "credit", amount, { locationId })],
  });
}

/**
 * register_close — what the count found against what the drawer should
 * hold, per tender (over: Cr, short: Dr):
 *
 *   short: Dr register_over_short / Cr the tender's account
 *   over:  Dr the tender's account / Cr register_over_short
 */
export function registerCloseJournal(
  session: RegisterSessionLike,
  ctx: PostingContext,
): JournalDraft | null {
  if (session.status !== "closed" || !session.closing || !session.closedAt) return null;
  const locationId = String(session.locationId);
  const lines: JournalLineInput[] = [];
  for (const [method, raw] of Object.entries(session.closing.variance ?? {})) {
    const variance = quantizeToCurrency(Number(raw) || 0, ctx.currency);
    if (variance === 0) continue;
    const account = ctx.accounts.tender(method as TenderKind, locationId);
    if (variance > 0) {
      lines.push(line(account, "debit", variance, { locationId, memo: `${method} over` }));
      lines.push(line(sys("register_over_short"), "credit", variance, { locationId }));
    } else {
      lines.push(line(sys("register_over_short"), "debit", -variance, { locationId }));
      lines.push(line(account, "credit", -variance, { locationId, memo: `${method} short` }));
    }
  }
  return draftOrNull({
    key: journalKey("register_session", session._id, "close"),
    date: new Date(session.closedAt),
    source: { kind: "register_session", id: String(session._id), ref: session.number },
    memo: `Register ${session.number} closed: over/short`,
    locationId,
    lines,
  });
}

// ---------------------------------------------------------------------------
// Money between accounts, openings, and journals typed by hand (G2's
// documents call these)
// ---------------------------------------------------------------------------

/** fund_transfer — Dr the account money went to / Cr the one it left. */
export function fundTransferJournal(
  transfer: {
    id: string;
    number?: string | null;
    date: Date;
    from: AccountRef;
    to: AccountRef;
    amount: number;
    locationId?: string | null;
    /** The branch whose cash each side is, when it is one branch's (else the transfer's branch). */
    fromLocationId?: string | null;
    toLocationId?: string | null;
    memo?: string | null;
  },
  ctx: PostingContext,
): JournalDraft | null {
  const amount = quantizeToCurrency(transfer.amount, ctx.currency);
  const locationId = transfer.locationId ?? null;
  return draftOrNull({
    key: journalKey("fund_transfer", transfer.id),
    date: transfer.date,
    source: { kind: "fund_transfer", id: transfer.id, ref: transfer.number ?? null },
    memo: transfer.memo ?? "Fund transfer",
    locationId,
    lines: [
      line(transfer.to, "debit", amount, { locationId: transfer.toLocationId ?? locationId }),
      line(transfer.from, "credit", amount, { locationId: transfer.fromLocationId ?? locationId }),
    ],
  });
}

/**
 * opening_balance — an account's balance on the day the business started
 * here, against opening_balance_equity. A positive amount is the account's
 * normal side (an asset or expense debited, anything else credited).
 */
export function openingBalanceJournal(
  opening: {
    id: string;
    date: Date;
    account: AccountRef;
    normalSide: "debit" | "credit";
    amount: number;
    locationId?: string | null;
    /** The branch whose cash the account is (stored when entered); none = `locationId`. */
    accountLocationId?: string | null;
    partyType?: "customer" | "supplier" | null;
    partyId?: string | null;
    memo?: string | null;
  },
  ctx: PostingContext,
): JournalDraft | null {
  const amount = quantizeToCurrency(opening.amount, ctx.currency);
  const locationId = opening.locationId ?? null;
  const other = opening.normalSide === "debit" ? "credit" : "debit";
  const accountLocationId = opening.accountLocationId ?? locationId;
  return draftOrNull({
    key: journalKey("opening_balance", opening.id),
    date: opening.date,
    source: { kind: "opening_balance", id: opening.id, ref: null },
    memo: opening.memo ?? "Opening balance",
    locationId,
    lines: [
      line(opening.account, opening.normalSide, amount, {
        locationId: accountLocationId,
        ...(opening.partyId ? { partyType: opening.partyType ?? null, partyId: opening.partyId } : {}),
      }),
      line(sys("opening_balance_equity"), other, amount, { locationId }),
    ],
  });
}

/** manual — the lines as typed; `postJournal` refuses them unless they balance. */
export function manualJournal(
  manual: { id: string; date: Date; lines: JournalLineInput[]; memo?: string | null; locationId?: string | null },
): JournalDraft {
  return {
    key: journalKey("manual", manual.id),
    date: manual.date,
    source: { kind: "manual", id: manual.id, ref: null },
    memo: manual.memo ?? undefined,
    locationId: manual.locationId ?? null,
    lines: manual.lines,
  };
}

// ---------------------------------------------------------------------------
// G2: money received from customers and paid to suppliers, and expenses
// ---------------------------------------------------------------------------

/** An allocation of a receipt or a payment as the rules read it. */
export interface AllocationLike {
  amount: number;
  at: Date;
  /** `receipt` / `payment` (or none): made with the document; anything else, a later batch. */
  batch?: string | null;
  /** The branch of the sale or bill it settles. */
  locationId?: unknown;
}

/**
 * The allocations made with the document (in its own journal) and the ones
 * applied later from its advance, by batch, each batch its own journal.
 */
export function splitAllocations<T extends AllocationLike>(
  allocations: readonly T[],
  initialBatch: string,
): { initial: T[]; later: Array<[string, T[]]> } {
  const initial: T[] = [];
  const later = new Map<string, T[]>();
  for (const entry of allocations) {
    const batch = entry.batch ?? initialBatch;
    if (batch === initialBatch) initial.push(entry);
    else later.set(batch, [...(later.get(batch) ?? []), entry]);
  }
  return { initial, later: [...later.entries()] };
}

const sumOf = (rows: ReadonlyArray<{ amount: number }>, currency: string) =>
  quantizeToCurrency(rows.reduce((sum, row) => sum + quantizeToCurrency(row.amount, currency), 0), currency);

export interface CustomerReceiptLike {
  _id: unknown;
  number: string;
  customerId: unknown;
  customerName: string;
  locationId: unknown;
  receivedAt: Date;
  method: string;
  accountId: unknown;
  /** The branch whose cash the account is (stored when taken); none = the receipt's branch. */
  accountLocationId?: unknown;
  amount: number;
  allocations: ReadonlyArray<AllocationLike & { saleNumber?: string }>;
}

/**
 * customer_receipt — money a customer paid toward their dues (D-E19):
 *
 *   Dr the account it landed in (cash, bank)              amount (a branch's cash at that branch)
 *   Cr accounts_receivable (customer, the sale's branch)  each due it paid
 *   Cr customer_advances (customer)                       what no due took (an advance)
 *
 * and, per later application of the advance (its batch):
 *
 *   Dr customer_advances / Cr accounts_receivable (each sale's branch)
 *
 * A reversed receipt's journals are reversed (post-events plans it).
 */
export function customerReceiptJournals(receipt: CustomerReceiptLike, ctx: PostingContext): JournalDraft[] {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(receipt.locationId);
  const party = { partyType: "customer" as const, partyId: String(receipt.customerId) };
  const source = { kind: "customer_receipt" as const, id: String(receipt._id), ref: receipt.number };
  const { initial, later } = splitAllocations(receipt.allocations, "receipt");
  const settles = (rows: typeof initial) =>
    rows.map((entry) =>
      line(sys("accounts_receivable"), "credit", q(entry.amount), {
        locationId: idOf(entry.locationId) ?? locationId,
        ...(entry.saleNumber ? { memo: entry.saleNumber } : {}),
        ...party,
      }),
    );
  const drafts: Array<JournalDraft | null> = [
    draftOrNull({
      key: journalKey("customer_receipt", String(receipt._id)),
      date: new Date(receipt.receivedAt),
      source,
      memo: `Receipt ${receipt.number} from ${receipt.customerName}`,
      locationId,
      lines: [
        line({ accountId: String(receipt.accountId) }, "debit", q(receipt.amount), {
          locationId: idOf(receipt.accountLocationId) ?? locationId,
          memo: receipt.method,
        }),
        ...settles(initial),
        line(sys("customer_advances"), "credit", q(receipt.amount - sumOf(initial, ctx.currency)), { locationId, memo: "advance", ...party }),
      ],
    }),
    ...later.map(([batch, rows]) =>
      draftOrNull({
        key: journalKey("customer_receipt", String(receipt._id), "apply", batch),
        date: new Date(rows[0]!.at),
        source,
        memo: `Advance of ${receipt.number} applied`,
        locationId,
        lines: [line(sys("customer_advances"), "debit", sumOf(rows, ctx.currency), { locationId, memo: "advance applied", ...party }), ...settles(rows)],
      }),
    ),
  ];
  return drafts.filter((draft): draft is JournalDraft => Boolean(draft));
}

/** Money review gap 2: one refund of a receipt's advance, as the rule reads it. */
export interface CustomerAdvanceRefundLike {
  _id: unknown;
  amount: number;
  at: Date;
  method: string;
  accountId: unknown;
  /** The branch whose cash the account is (stored when paid); none = the receipt's branch. */
  accountLocationId?: unknown;
}

export const customerAdvanceRefundKey = (receiptId: unknown, refundId: unknown) => journalKey("customer_receipt", String(receiptId), "refund", String(refundId));

/**
 * customer_receipt, an advance paid back (Money review gap 2) — one journal per refund, keyed by it:
 *
 *   Dr customer_advances (customer, the receipt's branch, where the advance was credited)
 *   Cr the account it left (a branch's cash at that branch)
 *
 * An undone refund's journal is reversed (post-events plans it).
 */
export function customerAdvanceRefundJournal(
  receipt: Pick<CustomerReceiptLike, "_id" | "number" | "customerId" | "customerName" | "locationId">,
  refund: CustomerAdvanceRefundLike,
  ctx: PostingContext,
): JournalDraft | null {
  const amount = quantizeToCurrency(refund.amount, ctx.currency);
  const locationId = String(receipt.locationId);
  return draftOrNull({
    key: customerAdvanceRefundKey(receipt._id, refund._id),
    date: new Date(refund.at),
    source: { kind: "customer_receipt", id: String(receipt._id), ref: receipt.number },
    memo: `Advance of ${receipt.number} paid back to ${receipt.customerName}`,
    locationId,
    lines: [
      line(sys("customer_advances"), "debit", amount, { locationId, memo: "advance refunded", partyType: "customer", partyId: String(receipt.customerId) }),
      line({ accountId: String(refund.accountId) }, "credit", amount, { locationId: idOf(refund.accountLocationId) ?? locationId, memo: refund.method }),
    ],
  });
}

export interface CustomerWriteOffLike {
  _id: unknown;
  customerId: unknown;
  customerName: string;
  kind: string;
  writtenOffAt: Date;
  lines: ReadonlyArray<{ amount: number; number: string; locationId: unknown }>;
}

/**
 * customer_write_off — what a customer owed, given up on (Money review gap 1:
 * a bad debt, or the rest of a due settled for less), each due at its own
 * branch, where its receivable was booked:
 *
 *   Dr bad_debts / Cr accounts_receivable (customer)     per due
 *
 * Undone as a whole: its journal is reversed (post-events plans it).
 */
export function customerWriteOffJournal(writeOff: CustomerWriteOffLike, ctx: PostingContext): JournalDraft | null {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const party = { partyType: "customer" as const, partyId: String(writeOff.customerId) };
  const first = writeOff.lines[0];
  return draftOrNull({
    key: journalKey("customer_write_off", String(writeOff._id)),
    date: new Date(writeOff.writtenOffAt),
    source: { kind: "customer_write_off", id: String(writeOff._id), ref: first?.number ?? null },
    memo: `${writeOff.kind === "settlement" ? "Settlement discount" : "Bad debt"} written off for ${writeOff.customerName}`,
    locationId: first ? String(first.locationId) : null,
    lines: writeOff.lines.flatMap((entry) => [
      line(sys("bad_debts"), "debit", q(entry.amount), { locationId: String(entry.locationId), memo: entry.number }),
      line(sys("accounts_receivable"), "credit", q(entry.amount), { locationId: String(entry.locationId), memo: entry.number, ...party }),
    ]),
  });
}

export interface SupplierPaymentLike {
  _id: unknown;
  number: string;
  supplierId: unknown;
  supplierName: string;
  locationId: unknown;
  paidAt: Date;
  method?: string | null;
  accountId?: unknown;
  /** The branch whose cash the account is (stored when paid, Money review gap 2); none = the payment's branch. */
  accountLocationId?: unknown;
  amount: number;
  /** G16: tax held back from the supplier, owed to the authority; the account paid `amount − withheldAmount`. */
  withheldAmount?: number | null;
  allocations: ReadonlyArray<AllocationLike & { billNumber?: string }>;
}

/**
 * supplier_payment — money paid to a supplier (P1's document, G2's posting):
 *
 *   Dr accounts_payable (supplier, the bill's branch)     each bill it paid
 *   Dr supplier_advances (supplier)                       what no bill took (an advance)
 *   Cr the account it left (cash, bank, cash in transit)  amount (a branch's cash at that branch)
 *
 * With tax withheld (G16), the account pays the rest and the withheld part is
 * owed to the authority instead:
 *
 *   Cr the account it left         amount − withheld
 *   Cr withholding_tax_payable     withheld
 *
 * and, per later allocation of the advance (supplier_payment_allocation):
 *
 *   Dr accounts_payable (each bill's branch) / Cr supplier_advances
 *
 * A payment recorded before G2 named no account: one whose method reads
 * "cash" left the branch's cash, any other the default bank.
 */
export function supplierPaymentJournals(payment: SupplierPaymentLike, ctx: PostingContext): JournalDraft[] {
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const locationId = String(payment.locationId);
  const party = { partyType: "supplier" as const, partyId: String(payment.supplierId) };
  const source = { kind: "supplier_payment" as const, id: String(payment._id), ref: payment.number };
  const account: AccountRef = payment.accountId
    ? { accountId: String(payment.accountId) }
    : /cash/i.test(payment.method ?? "")
      ? ctx.accounts.cash(locationId)
      : ctx.accounts.bank();
  const { initial, later } = splitAllocations(payment.allocations, "payment");
  const withheld = Math.min(q(payment.amount), Math.max(0, q(Number(payment.withheldAmount) || 0)));
  const pays = (rows: typeof initial) =>
    rows.map((entry) =>
      line(sys("accounts_payable"), "debit", q(entry.amount), {
        locationId: idOf(entry.locationId) ?? locationId,
        ...(entry.billNumber ? { memo: entry.billNumber } : {}),
        ...party,
      }),
    );
  const drafts: Array<JournalDraft | null> = [
    draftOrNull({
      key: journalKey("supplier_payment", String(payment._id)),
      date: new Date(payment.paidAt),
      source,
      memo: `Payment ${payment.number} to ${payment.supplierName}`,
      locationId,
      lines: [
        ...pays(initial),
        line(sys("supplier_advances"), "debit", q(payment.amount - sumOf(initial, ctx.currency)), { locationId, memo: "advance", ...party }),
        line(account, "credit", q(payment.amount - withheld), {
          // Money review gap 2: a branch's cash sits at its own branch, wherever the payment was made from.
          locationId: idOf(payment.accountLocationId) ?? locationId,
          ...(payment.method ? { memo: payment.method } : {}),
        }),
        line(sys("withholding_tax_payable"), "credit", withheld, { locationId, memo: "withheld", ...party }),
      ],
    }),
    ...later.map(([batch, rows]) =>
      draftOrNull({
        key: journalKey("supplier_payment", String(payment._id), "apply", batch),
        date: new Date(rows[0]!.at),
        source,
        memo: `Advance of ${payment.number} allocated`,
        locationId,
        lines: [...pays(rows), line(sys("supplier_advances"), "credit", sumOf(rows, ctx.currency), { locationId, memo: "advance allocated", ...party })],
      }),
    ),
  ];
  return drafts.filter((draft): draft is JournalDraft => Boolean(draft));
}

export interface ExpenseLike {
  _id: unknown;
  number: string;
  date: Date;
  locationId?: unknown;
  categoryAccountId: unknown;
  amount: number;
  /** G13: the input tax inside `amount`, reclaimable; absent or 0: none. */
  taxAmount?: number;
  description: string;
  paidAccountId?: unknown;
  /** The branch whose cash `paidAccountId` is (stored when chosen); none = the expense's branch. */
  paidLocationId?: unknown;
  revision: number;
  settlement?: { paidAt: Date; accountId: unknown; locationId?: unknown; sequence: number } | null;
}

export const expenseRevisionKey = (expenseId: unknown, revision: number) => journalKey("expense", String(expenseId), `v${revision}`);
export const expenseSettlementKey = (expenseId: unknown, sequence: number) => journalKey("expense", String(expenseId), "settle", sequence);

/**
 * expense — a cost entered by hand (main-app's expense, on the chart):
 *
 *   paid:   Dr the category's account / Cr the account it was paid from
 *   unpaid: Dr the category's account / Cr accounts_payable (a payable, never cash)
 *
 * With input tax inside the amount (G13), the category takes the amount net
 * of it and the tax goes to input_tax_receivable, to be reclaimed:
 *
 *   Dr the category's account (amount − tax) / Dr input_tax_receivable (tax) / Cr as above (amount)
 *
 * The cost sits at the expense's branch (none: head office); a branch's cash
 * it was paid from sits at that cash's own branch (`paidLocationId`), as a
 * transfer's does, so the branch's cash book moves with the drawer.
 *
 * keyed by its revision: an edit that moves money posts the next revision and
 * the reversal of the one before (post-events plans it).
 */
export function expenseJournal(expense: ExpenseLike, ctx: PostingContext): JournalDraft | null {
  const amount = quantizeToCurrency(expense.amount, ctx.currency);
  const tax = Math.min(amount, Math.max(0, quantizeToCurrency(Number(expense.taxAmount) || 0, ctx.currency)));
  const locationId = idOf(expense.locationId);
  const credit: AccountRef = expense.paidAccountId ? { accountId: String(expense.paidAccountId) } : sys("accounts_payable");
  return draftOrNull({
    key: expenseRevisionKey(expense._id, expense.revision),
    date: new Date(expense.date),
    source: { kind: "expense", id: String(expense._id), ref: expense.number },
    memo: `Expense ${expense.number}: ${expense.description}`,
    locationId,
    lines: [
      line({ accountId: String(expense.categoryAccountId) }, "debit", quantizeToCurrency(amount - tax, ctx.currency), { locationId }),
      line(sys("input_tax_receivable"), "debit", tax, { locationId }),
      line(credit, "credit", amount, {
        locationId: expense.paidAccountId ? (idOf(expense.paidLocationId) ?? locationId) : locationId,
        memo: expense.paidAccountId ? "paid" : "unpaid",
      }),
    ],
  });
}

/**
 * expense settlement — an unpaid expense paid later, its own dated event:
 *
 *   Dr accounts_payable / Cr the account it was paid from
 */
export function expenseSettlementJournal(expense: ExpenseLike, ctx: PostingContext): JournalDraft | null {
  const settlement = expense.settlement;
  if (!settlement || expense.paidAccountId) return null;
  const amount = quantizeToCurrency(expense.amount, ctx.currency);
  const locationId = idOf(expense.locationId);
  return draftOrNull({
    key: expenseSettlementKey(expense._id, settlement.sequence),
    date: new Date(settlement.paidAt),
    source: { kind: "expense", id: String(expense._id), ref: expense.number },
    memo: `Expense ${expense.number} paid`,
    locationId,
    lines: [
      line(sys("accounts_payable"), "debit", amount, { locationId, memo: "expense paid" }),
      line({ accountId: String(settlement.accountId) }, "credit", amount, { locationId: idOf(settlement.locationId) ?? locationId }),
    ],
  });
}

export interface OpeningDueLike {
  _id: unknown;
  number: string;
  partyType: "customer" | "supplier";
  partyId: unknown;
  partyName: string;
  locationId: unknown;
  date: Date;
  amount: number;
}

/**
 * opening_due — a due carried over from the old system (G2, owner
 * 2026-10-13), at its branch, with its party:
 *
 *   a customer's:  Dr accounts_receivable (customer) / Cr opening_balance_equity
 *   a supplier's:  Dr opening_balance_equity / Cr accounts_payable (supplier)
 *
 * Receipts and payments then settle it like a sale's due or a bill. A
 * reversed one is reversed (post-events plans it).
 */
export function openingDueJournal(due: OpeningDueLike, ctx: PostingContext): JournalDraft | null {
  const amount = quantizeToCurrency(due.amount, ctx.currency);
  const locationId = String(due.locationId);
  const party = { partyType: due.partyType, partyId: String(due.partyId) };
  const owedToUs = due.partyType === "customer";
  return draftOrNull({
    key: journalKey("opening_due", String(due._id)),
    date: new Date(due.date),
    source: { kind: "opening_due", id: String(due._id), ref: due.number },
    memo: `Opening due ${due.number}: ${due.partyName}`,
    locationId,
    lines: owedToUs
      ? [
          line(sys("accounts_receivable"), "debit", amount, { locationId, memo: due.number, ...party }),
          line(sys("opening_balance_equity"), "credit", amount, { locationId }),
        ]
      : [
          line(sys("opening_balance_equity"), "debit", amount, { locationId }),
          line(sys("accounts_payable"), "credit", amount, { locationId, memo: due.number, ...party }),
        ],
  });
}
