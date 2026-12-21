import "server-only";
import { assertNotCateringQuotation } from "@/lib/catering/events/event-terms"; // Catering port (posmic BT C1, D-805)
import { isValidId } from "@/lib/ids";

import { eq } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { findCustomerForSale } from "@/lib/customers/customers";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { quotations, sales } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import type { PosOperator } from "@/lib/pos/operator";
import { priceSaleLines, type PriceSaleLineInput, type SaleDiscountRequest } from "@/lib/sales/sale-pricing";
import { normalizeQuotationSettings } from "@/lib/settings/sections/quotations";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { assertQuotationAction, isQuotationExpired, QuotationRuleError, REOPENED_STATUS } from "./quotation-rules";
import { loadQuotation, lockQuotation, quotationEvent, readQuotations, setQuotationStatus } from "./quotation-store";
import { assertQuotationsOn } from "./quotation-switch";
import type { QuotationDiscount, QuotationLineRecord, QuotationRecord } from "./quotation-types";

/**
 * A quotation made into a sale (docs/QUOTATION_PLAN.md §4.4, P1, P4, P8,
 * P10–P14). The sale itself is createSale's, through the one pricing engine;
 * this file only says what a quotation changes about it:
 *
 * - `quotationTermsForSale` (before pricing): the switch, `quotations.convert`,
 *   online only, a sent or accepted quotation at the sale's branch for the same
 *   customer. Each cart line naming a `quotationLineId` sells at most the
 *   quoted quantity (P8: more is a separate line at today's price). While the
 *   quotation is valid and Settings → Quotations sells at the quoted prices
 *   (P1), those lines take the quoted price and discount, and the sale its
 *   discount, already approved (no key, no limit again); an amount off is
 *   scaled to the part of the quotation sold (P10). Otherwise the sale is
 *   priced as today's. Tax is always today's (P4); a combo sells at its
 *   price and recipe of today, with the quoted discount on top.
 * - `claimQuotationInSale` / `markQuotationConverted` (in the sale's
 *   transaction): the row held `FOR UPDATE` and checked again (P11), then the
 *   sale names it and it is `converted` with an event.
 * - `reopenQuotationInVoid` (in a void's transaction): accepted again (P12).
 * - `quotationForSale`: the cart a screen starts from, with the price choice
 *   and the warnings (P1, P4).
 */

/** A quotation's line as the cart names it. */
export interface QuotationCartLine extends PriceSaleLineInput {
  quotationLineId?: string | null;
}

/** P1: the quoted prices, or today's (`expired`: past its last day; `setting`: Settings → Quotations). */
export type QuotationPricing = "quoted" | "today";

/** What a quotation changes about a sale (see `quotationTermsForSale`). */
export interface QuotationSaleTerms<L extends QuotationCartLine = QuotationCartLine> {
  quotation: QuotationRecord;
  pricing: QuotationPricing;
  /** The cart's lines with the quoted discounts in place. */
  lines: L[];
  discount: SaleDiscountRequest | null;
  quotedPrices: Map<number, number> | null;
  quotedDiscounts: { lines: Set<number>; sale: boolean } | null;
}

const EPSILON = 0.000001;

function sameDiscount(a: { type: string; value: number } | null | undefined, b: { type: string; value: number } | null | undefined): boolean {
  if (!a || !(Number(a.value) > 0)) return !b || !(Number(b.value) > 0);
  return Boolean(b) && a.type === b!.type && Math.abs(Number(a.value) - Number(b!.value)) < EPSILON;
}

/** The business day `now` falls on (validity is read in it, P6). */
export function quotationToday(settings: Pick<ISettingsData, "general">, now: Date): string {
  return businessDay(now, resolveTimeZone(settings.general?.timezone));
}

/** P1: which prices a sale made from this quotation takes today. */
export function quotationPricingOf(
  quotation: Pick<QuotationRecord, "status" | "validUntil">,
  settings: Pick<ISettingsData, "general" | "quotations">,
  now: Date,
): { pricing: QuotationPricing; reason: "expired" | "setting" | null } {
  if (isQuotationExpired(quotation, quotationToday(settings, now))) return { pricing: "today", reason: "expired" };
  if (normalizeQuotationSettings(settings.quotations).convertPrice === "today") return { pricing: "today", reason: "setting" };
  return { pricing: "quoted", reason: null };
}

/**
 * A quoted line's price as the shelf marks it today: the quotation keeps it net of tax when its prices
 * included tax (as a sale stores it), so with prices that include tax it is grossed up at the quoted rate.
 */
export function quotedShelfPrice(line: Pick<QuotationLineRecord, "unitPrice" | "taxGroup">, pricesIncludeTax: boolean, currency: string): number {
  if (!pricesIncludeTax) return line.unitPrice;
  return quantizeToCurrency(line.unitPrice * (1 + (Number(line.taxGroup?.rate) || 0) / 100), currency);
}

/**
 * A quoted discount for the part sold (P10): a percent as quoted; an amount scaled by `share`
 * (what is sold of what was quoted), to the currency. Null when nothing is left of it.
 */
export function scaledQuotedDiscount<D extends { type: "percent" | "amount"; value: number }>(discount: D | null | undefined, share: number, currency: string): D | null {
  if (!discount || !(Number(discount.value) > 0)) return null;
  if (discount.type === "percent" || share >= 1 - EPSILON) return discount;
  const value = quantizeToCurrency(discount.value * Math.max(0, share), currency);
  return value > 0 ? { ...discount, value } : null;
}

function digits(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "");
}

/** A walk-in's phone or email, as the quotation names them, on the sale's customer (P2). */
function sameContact(quotation: Pick<QuotationRecord, "customerPhone" | "customerEmail">, customer: Pick<CustomerSaleView, "phone" | "email">): boolean {
  const quotedPhone = digits(quotation.customerPhone);
  const phone = digits(customer.phone);
  if (quotedPhone.length >= 7 && phone.length >= 7 && (quotedPhone.endsWith(phone) || phone.endsWith(quotedPhone))) return true;
  const quotedEmail = String(quotation.customerEmail ?? "").trim().toLowerCase();
  return Boolean(quotedEmail) && quotedEmail === String(customer.email ?? "").trim().toLowerCase();
}

/** The sale's customer must be the quotation's: the same record, or a walk-in's phone or email (P2). */
function assertSameCustomer(quotation: QuotationRecord, customer: CustomerSaleView | null): void {
  if (quotation.customerId) {
    if (customer?.id !== quotation.customerId) throw new ValidationError(`${quotation.number} is for ${quotation.customerName}: sell it to the same customer`);
    return;
  }
  if (!quotation.customerPhone && !quotation.customerEmail) return;
  if (!customer || !sameContact(quotation, customer)) {
    throw new ValidationError(`${quotation.number} is for ${quotation.customerName}: sell it to a customer with the same phone or email`);
  }
}

/** A rule's no as the API answers it: 409. */
function conflictOf(error: unknown): unknown {
  return error instanceof QuotationRuleError ? new ConflictError(error.message, { code: error.code }) : error;
}

/** Refuses a quotation that can no longer be sold: converted (P11), declined, cancelled or a draft. */
function assertConvertible(quotation: QuotationRecord, today: string): void {
  if (quotation.status === "converted") throw new ConflictError(`${quotation.number} has already been made into a sale`, { code: "QUOTATION_CONVERTED" });
  try {
    assertQuotationAction("convert", quotation, today);
  } catch (error) {
    throw conflictOf(error);
  }
}

/**
 * §4.4 steps 1–4, before the sale is priced: what the quotation lets the sale do, or why it may not be
 * made from it. The lines and the sale discount come back as the engine is to price them.
 */
export async function quotationTermsForSale<L extends QuotationCartLine>(
  input: { quotationId: string; lines: readonly L[]; discount?: SaleDiscountRequest | null },
  context: {
    locationId: string;
    customer: CustomerSaleView | null;
    operator: Pick<PosOperator, "permissions">;
    settings: ISettingsData;
    now: Date;
    offlineReplay: boolean;
  },
): Promise<QuotationSaleTerms<L>> {
  const { settings, now } = context;
  if (context.offlineReplay) throw new ValidationError("A quotation can only be made into a sale online");
  // Catering port (posmic BT C1, D-805): a catering event's quotation is billed by the event's close, never here (409).
  if (isValidId(input.quotationId)) await assertNotCateringQuotation(input.quotationId);
  await assertQuotationsOn(settings);
  if (!hasPermission(context.operator.permissions, "quotations.convert")) throw new AuthorizationError("You cannot make a quotation into a sale");
  const quotation = await loadQuotation(String(input.quotationId ?? "").trim());
  if (!quotation) throw new NotFoundError("Quotation");
  if (quotation.locationId !== context.locationId) throw new ValidationError(`${quotation.number} is for another branch: sell it there`);
  assertConvertible(quotation, quotationToday(settings, now));
  assertSameCustomer(quotation, context.customer);

  const currency = settings.general?.defaultCurrency || "USD";
  const { pricing } = quotationPricingOf(quotation, settings, now);
  const pricesIncludeTax = settings.general?.pricesIncludeTax === true;
  const quotedLines = new Map(quotation.lines.map((line) => [line._id, line]));
  const used = new Set<string>();
  const quotedPrices = new Map<number, number>();
  const quotedLineDiscounts = new Set<number>();
  // What is sold of what was quoted, by the quoted lines' amounts: an amount off the whole is scaled by it.
  let soldAmount = 0;
  const lines = input.lines.map((line, index): L => {
    const lineId = String(line.quotationLineId ?? "").trim().toLowerCase();
    if (!lineId) return line;
    const quoted = quotedLines.get(lineId);
    if (!quoted) throw new ValidationError(`Line ${index + 1} is not on ${quotation.number}`);
    if (used.has(lineId)) throw new ValidationError(`${quoted.name} is on the sale twice from ${quotation.number}: sell it on one line`);
    used.add(lineId);
    if (String(line.productId ?? "").trim().toLowerCase() !== quoted.productId || (line.variantId ? String(line.variantId).trim().toLowerCase() : null) !== quoted.variantId) {
      throw new ValidationError(`Line ${index + 1} is not ${quoted.name}, as ${quotation.number} quoted it`);
    }
    // P8: the quoted quantity at most; more is a separate line, priced as any.
    if (Number(line.qty) > quoted.qty + EPSILON) {
      throw new ValidationError(`${quoted.name}: ${quotation.number} quoted ${quoted.qty} ${quoted.unitSymbol}; to sell more, add another line`);
    }
    const share = quoted.qty > 0 ? Math.min(1, Math.max(0, Number(line.qty)) / quoted.qty) : 0;
    soldAmount += quoted.amount * share;
    if (pricing !== "quoted") return line;
    let next: L = line;
    // A combo sells at its own price today (docs/COMBO_PLAN.md P14); every other line at the quoted one.
    if (quoted.kind !== "combo") {
      const price = quotedShelfPrice(quoted, pricesIncludeTax, currency);
      quotedPrices.set(index, price);
      // Sent back as quoted, or not at all, the price is no override.
      if (line.price !== undefined && line.price !== null && Math.abs(Number(line.price) - price) < EPSILON) next = { ...next, price: null };
    }
    // The quoted discount, unless the cart asks for another: that one is measured as on any sale.
    const quotedDiscount = quoted.lineDiscount ? { type: quoted.lineDiscount.type, value: quoted.lineDiscount.value } : null;
    if (line.lineDiscount === undefined || line.lineDiscount === null || sameDiscount(line.lineDiscount, quotedDiscount)) {
      const scaled = scaledQuotedDiscount(quotedDiscount, share, currency);
      next = { ...next, lineDiscount: scaled };
      if (scaled) quotedLineDiscounts.add(index);
    }
    return next;
  });
  if (used.size === 0) throw new ValidationError(`Sell at least one line of ${quotation.number}`);

  let discount = input.discount && input.discount.value > 0 ? input.discount : null;
  let quotedSaleDiscount = false;
  if (pricing === "quoted" && quotation.discount && (!discount || sameDiscount(discount, quotation.discount))) {
    const quotedAmount = quotation.lines.reduce((sum, line) => sum + line.amount, 0);
    const scaled = scaledQuotedDiscount(quotation.discount, quotedAmount > 0 ? soldAmount / quotedAmount : 1, currency);
    discount = scaled ? saleDiscountOf(scaled) : null;
    quotedSaleDiscount = Boolean(scaled);
  }
  return {
    quotation,
    pricing,
    lines,
    discount,
    quotedPrices: pricing === "quoted" ? quotedPrices : null,
    quotedDiscounts: pricing === "quoted" ? { lines: quotedLineDiscounts, sale: quotedSaleDiscount } : null,
  };
}

function saleDiscountOf(discount: QuotationDiscount): SaleDiscountRequest {
  return { type: discount.type, value: discount.value, ...(discount.reason ? { reason: discount.reason } : {}), ...(discount.note ? { note: discount.note } : {}) };
}

/**
 * P11, first in the sale's transaction: the quotation's row held until it commits, then checked again.
 * Someone converting it at the same moment waits here and is refused once the first sale is in.
 */
export async function claimQuotationInSale(tx: Tx, terms: Pick<QuotationSaleTerms, "quotation">, settings: Pick<ISettingsData, "general">, now: Date): Promise<void> {
  const held = await lockQuotation(tx, terms.quotation._id);
  if (!held) throw new NotFoundError("Quotation");
  assertConvertible(held, quotationToday(settings, now));
  // Edited since it was read (a new revision, or new lines): the prices taken may no longer be the quotation's.
  if (held.revision !== terms.quotation.revision || held.updatedAt.getTime() !== terms.quotation.updatedAt.getTime()) {
    throw new ConflictError(`${held.number} changed while this sale was being made: open it again`, { code: "QUOTATION_CHANGED" });
  }
}

/** P11, once the sale is written in the same transaction: the sale names the quotation, which is converted. */
export async function markQuotationConverted(
  tx: Tx,
  terms: Pick<QuotationSaleTerms, "quotation" | "pricing">,
  sale: { _id: string; number: string },
  actor: { userId: string; name: string },
  now: Date,
): Promise<void> {
  await tx.update(sales).set({ quotationId: terms.quotation._id }).where(eq(sales._id, sale._id));
  const moved = await setQuotationStatus(tx, terms.quotation._id, "converted", {
    at: now,
    saleId: sale._id,
    from: ["sent", "accepted"],
    event: quotationEvent("converted", now, actor, { saleId: sale._id, saleNumber: sale.number, ...(terms.pricing === "today" ? { note: "today's prices" } : {}) }),
  });
  if (!moved) throw new ConflictError(`${terms.quotation.number} has already been made into a sale`, { code: "QUOTATION_CONVERTED" });
}

/** The Activity log's row for a conversion, after the sale commits. */
export async function auditQuotationConverted(context: AuditContext, terms: Pick<QuotationSaleTerms, "quotation" | "pricing">, sale: { _id: string; number: string }): Promise<void> {
  const { quotation } = terms;
  await audit(context, {
    action: "STATUS_CHANGE",
    resource: "quotation",
    resourceId: quotation._id,
    resourceName: quotation.number,
    changes: {
      before: { status: quotation.status },
      after: { status: "converted" },
      summary: `${quotation.number} made into sale ${sale.number}${terms.pricing === "today" ? " at today's prices" : ""}`,
    },
    metadata: { saleId: sale._id, saleNumber: sale.number, pricing: terms.pricing, revision: quotation.revision },
  });
}

/**
 * P12, in a void's transaction: the quotation the sale was made from is accepted again (it can be sold
 * once more while valid), with the void in its history. A return leaves it as it is. Null without one.
 */
export async function reopenQuotationInVoid(
  tx: Tx,
  sale: { _id: string; number: string },
  actor: { userId: string; name: string },
  reason: string,
  now: Date,
): Promise<{ _id: string; number: string } | null> {
  const [quotation] = await readQuotations(tx, eq(quotations.convertedSaleId, sale._id), { lock: true });
  if (!quotation) return null;
  await setQuotationStatus(tx, quotation._id, REOPENED_STATUS, {
    at: now,
    from: ["converted"],
    event: quotationEvent("reopened", now, actor, { saleId: sale._id, saleNumber: sale.number, note: `${sale.number} voided: ${reason}`.slice(0, 500) }),
  });
  return { _id: quotation._id, number: quotation.number };
}

/** The Activity log's row for a quotation its sale's void reopened. */
export async function auditQuotationReopened(context: AuditContext, quotation: { _id: string; number: string }, sale: { number: string }): Promise<void> {
  await audit(context, {
    action: "STATUS_CHANGE",
    resource: "quotation",
    resourceId: quotation._id,
    resourceName: quotation.number,
    changes: { before: { status: "converted" }, after: { status: REOPENED_STATUS }, summary: `${quotation.number} accepted again: sale ${sale.number} was voided` },
    metadata: { saleNumber: sale.number },
  });
}

// ---------------------------------------------------------------------------
// The cart a screen starts from (GET /api/sales/quotations/{id}/sale)
// ---------------------------------------------------------------------------

/** One cart line from a quotation line: the most it may sell, at what. */
export interface QuotationSaleLine {
  quotationLineId: string;
  productId: string;
  variantId: string | null;
  kind: QuotationLineRecord["kind"];
  name: string;
  sku: string | null;
  unitSymbol: string;
  unitDecimals: number;
  /** As quoted: the most this line sells (P8). */
  qty: number;
  /** The quoted line's amount (net), which an amount off the whole is shared by when less is sold (P10). */
  amount: number;
  /** The price per unit as the shelf marks it: the quoted one (P1), else today's. */
  price: number;
  /** The quoted price, as the shelf marks it, whichever is taken. */
  quotedPrice: number;
  priceLocked: boolean;
  lineDiscount: { type: "percent" | "amount"; value: number } | null;
  /** A combo's items as quoted (docs/COMBO_PLAN.md P14: it sells as it holds today). */
  combo: { items: Array<{ productId: string; variantId: string | null; qty: number }> } | null;
  note: string | null;
}

/**
 * P4: what a screen warns about, in the words of `quotations.convert.warnings.<warning>`
 * (`expired` takes `{date}`, `totalChanged` `{quoted}` and `{today}`).
 */
// i18n-prefix: quotations.convert.warnings.
export type QuotationSaleWarning = "expired" | "pricesToday" | "taxChanged" | "totalChanged";

export interface QuotationSaleTotals {
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
}

export interface QuotationForSale {
  quotation: Pick<
    QuotationRecord,
    "_id" | "number" | "revision" | "status" | "locationId" | "customerId" | "customerName" | "customerPhone" | "customerEmail" | "salespersonId" | "validUntil" | "currency"
  > & { expired: boolean };
  pricing: QuotationPricing;
  /** Why today's prices: past its last day, or Settings → Quotations; null for the quoted ones. */
  pricingReason: "expired" | "setting" | null;
  /** The sale's customer: a record, or a walk-in found by phone or email, else made (createSale's `customer`). */
  customerId: string | null;
  /** The quotation's customer record as a sale reads them (their group, balances), for the screen to attach. */
  customerRecord: CustomerSaleView | null;
  customer: { name: string; phone: string | null; email: string | null } | null;
  salespersonId: string | null;
  lines: QuotationSaleLine[];
  /** The quotation's sale discount, with the quoted prices only. */
  discount: SaleDiscountRequest | null;
  /** The exemption it was quoted with when it was typed for it (a customer's own comes with the customer). */
  taxExempt: { reason: string; reference?: string } | null;
  /** As quoted, and the whole quotation as it sells today (tax at today's rates, P4). */
  quoted: QuotationSaleTotals;
  today: QuotationSaleTotals;
  warnings: QuotationSaleWarning[];
}

/**
 * The cart for a sale made from a quotation, for the back-office form and the till (P14), with the price
 * choice of P1 and the warnings of P4: past its last day, at today's prices, its tax rates changed since,
 * its total no longer what was quoted. Refused like a sale would be: switched off, not convertible, not
 * the viewer's branch, without `quotations.convert` and `sales.create`.
 */
export async function quotationForSale(
  id: string,
  viewer: { id: string; isOwner: boolean; permissions: string[]; scope: LocationScope },
  options: { settings: ISettingsData; now?: Date },
): Promise<QuotationForSale> {
  const { settings } = options;
  const now = options.now ?? new Date();
  await assertQuotationsOn(settings);
  if (!hasPermission(viewer.permissions, "quotations.convert") || !hasPermission(viewer.permissions, "sales.create")) {
    throw new AuthorizationError("You cannot make a quotation into a sale");
  }
  const quotation = await loadQuotation(id);
  if (!quotation || !canAccessLocation(viewer.scope, quotation.locationId)) throw new NotFoundError("Quotation");
  await assertNotCateringQuotation(quotation._id); // Catering port (posmic BT C1, D-805): 409
  const today = quotationToday(settings, now);
  assertConvertible(quotation, today);

  const currency = settings.general?.defaultCurrency || "USD";
  const { pricing, reason } = quotationPricingOf(quotation, settings, now);
  const pricesIncludeTax = settings.general?.pricesIncludeTax === true;
  const lines: QuotationSaleLine[] = quotation.lines.map((line) => {
    const quotedPrice = line.kind === "combo" ? 0 : quotedShelfPrice(line, pricesIncludeTax, currency);
    return {
      quotationLineId: line._id,
      productId: line.productId,
      variantId: line.variantId,
      kind: line.kind,
      name: line.name,
      sku: line.sku,
      unitSymbol: line.unitSymbol,
      unitDecimals: line.unitDecimals,
      qty: line.qty,
      amount: line.amount,
      price: quotedPrice,
      quotedPrice,
      priceLocked: pricing === "quoted" && line.kind !== "combo",
      lineDiscount: pricing === "quoted" && line.lineDiscount ? { type: line.lineDiscount.type, value: line.lineDiscount.value } : null,
      combo: line.combo ? { items: line.combo.parts.map((part) => ({ productId: part.productId, variantId: part.variantId, qty: part.qty })) } : null,
      note: line.note,
    };
  });
  const discount = pricing === "quoted" && quotation.discount ? saleDiscountOf(quotation.discount) : null;
  const taxExempt = quotation.taxExemption?.source === "manual"
    ? { reason: quotation.taxExemption.reason, ...(quotation.taxExemption.reference ? { reference: quotation.taxExemption.reference } : {}) }
    : null;

  // The whole quotation as it would sell now: its customer's group, today's rates and combos.
  const customer = quotation.customerId ? await findCustomerForSale(quotation.customerId) : null;
  const priced = await priceSaleLines({
    channel: "backoffice",
    locationId: quotation.locationId,
    customer,
    lines: lines.map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      qty: line.qty,
      lineDiscount: line.lineDiscount,
      ...(line.combo ? { combo: line.combo } : {}),
    })),
    discount,
    taxExempt,
    operator: { id: viewer.id, isOwner: viewer.isOwner, permissions: viewer.permissions },
    settings,
    now,
    quotedPrices: pricing === "quoted" ? new Map(lines.flatMap((line, index) => (line.priceLocked ? [[index, line.quotedPrice] as const] : []))) : null,
    preview: true,
  });
  // Today's price where the quoted one is not taken.
  for (const [index, line] of lines.entries()) {
    if (!line.priceLocked && line.kind !== "combo") line.price = priced.priced[index]!.price;
  }
  const todayTotals: QuotationSaleTotals = { subtotal: priced.stored.subtotal, discount: priced.stored.discount, tax: priced.totals.tax, total: priced.totals.total };
  const quotedTotals: QuotationSaleTotals = { subtotal: quotation.subtotal, discount: quotation.discountTotal, tax: quotation.taxTotal, total: quotation.total - quotation.rounding };

  const warnings: QuotationSaleWarning[] = [];
  if (reason === "expired") warnings.push("expired");
  if (pricing === "today") warnings.push("pricesToday");
  const taxChanged = quotation.lines.some((line, index) => {
    if (line.kind === "combo") return false;
    const soldIndex = priced.sold.findIndex((entry) => entry.cartIndex === index);
    const rate = soldIndex >= 0 ? (priced.totals.lineRates[soldIndex] ?? 0) * 100 : 0;
    return Math.abs(rate - (Number(line.taxGroup?.rate) || 0)) > 0.0001;
  });
  if (taxChanged) warnings.push("taxChanged");
  if (Math.abs(todayTotals.total - quotedTotals.total) > 0.004) warnings.push("totalChanged");

  return {
    quotation: {
      _id: quotation._id,
      number: quotation.number,
      revision: quotation.revision,
      status: quotation.status,
      locationId: quotation.locationId,
      customerId: quotation.customerId,
      customerName: quotation.customerName,
      customerPhone: quotation.customerPhone,
      customerEmail: quotation.customerEmail,
      salespersonId: quotation.salespersonId,
      validUntil: quotation.validUntil,
      currency: quotation.currency,
      expired: isQuotationExpired(quotation, today),
    },
    pricing,
    pricingReason: reason,
    customerId: quotation.customerId,
    customerRecord: customer,
    customer:
      !quotation.customerId && (quotation.customerPhone || quotation.customerEmail)
        ? { name: quotation.customerName, phone: quotation.customerPhone, email: quotation.customerEmail }
        : null,
    salespersonId: quotation.salespersonId,
    lines,
    discount,
    taxExempt,
    quoted: quotedTotals,
    today: todayTotals,
    warnings,
  };
}
