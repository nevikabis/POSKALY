import "server-only";

import { and, count, desc, eq, gte, ilike, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import type { NextRequest } from "next/server";
import * as z from "zod";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError, isUniqueViolation } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import type { ApprovalNeed } from "@/lib/access/role-limits";
import { canAccessLocation, scopeOf, type LocationScope } from "@/lib/access/scope";
import { audit, auditCreate, createAuditContext, type AuditContext } from "@/lib/audit";
import { findCustomerForSale } from "@/lib/customers/customers";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { addDays, businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency, roundMoney } from "@/lib/intl/money";
import { formatPartyAddress } from "@/lib/parties/contact";
import { db } from "@/lib/pg/client";
import { naturalSortKey, listOrder } from "@/lib/pg/list-order";
import { customers, locations, products, quotationLines, quotations, sales, stockLevels, users } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { priceSaleLines, type LinePriceSource, type PricedSale, type PriceSaleLineInput } from "@/lib/sales/sale-pricing";
import { MAX_SALE_LINES } from "@/lib/sales/sale-types";
import { resolveSalesperson } from "@/lib/sales/salesperson";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { normalizeQuotationSettings } from "@/lib/settings/sections/quotations";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import {
  allowedQuotationActions,
  assertQuotationAction,
  checkValidUntil,
  defaultValidUntil,
  isQuotationExpired,
  OPEN_QUOTATION_STATUSES,
  QUOTATION_ACTION_PERMISSIONS,
  QUOTATION_ACTIONS,
  quotationListStatus,
  QuotationRuleError,
  revisionAfterEdit,
  type QuotationAction,
} from "./quotation-rules";
import { insertQuotation, loadQuotation, lockQuotation, quotationEvent, replaceQuotationLines, setQuotationStatus } from "./quotation-store";
import { cateringQuotationAcceptedInTx } from "@/lib/catering/events/event-terms"; // Catering port (posmic BT C1, D-805)
import { assertQuotationsOn } from "./quotation-switch";
import type {
  NewQuotationRecord,
  QuotationLineRecord,
  QuotationListStatus,
  QuotationPriceSource,
  QuotationRecord,
  QuotationStatus,
} from "./quotation-types";

/**
 * Quotations: the service the API and the screens share
 * (docs/QUOTATION_PLAN.md §4.3), built on W0's store and rules in the shape
 * of lib/purchasing/purchase-orders.ts.
 *
 * - Every price, discount and tax comes from `priceSaleLines`, the engine a
 *   sale prices with, as the person writing the quotation (P7): what the
 *   client sends as a price or a total is never kept. A discount or a typed
 *   price past their keys or limits is refused, since nobody types a PIN in
 *   the back office; a gift card is refused (P13).
 * - A quotation is one branch's (P17): it is read and written only by staff
 *   who work there, and is "not found" to anyone else.
 * - A sent or accepted quotation edited goes back to draft with its revision
 *   raised (P9); extending moves its last day only.
 * - Every status change is a claim (`… where status = <what it was>`), so two
 *   people cannot move the same quotation twice; every change is in the
 *   Activity log (resource `quotation`).
 * - While Settings → Quotations is off, all of it answers 404 (P15).
 *
 * Nothing here writes stock, the journal or a tender.
 */

// ---------------------------------------------------------------------------
// Request shapes
// ---------------------------------------------------------------------------

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const text = (max: number) => z.string().trim().max(max);
const day = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date");

export const QuotationLineInputSchema = z.object({
  productId: recordId,
  variantId: recordId.nullish(),
  /**
   * BT Wholesale QA (posmic D-804): quoted in this pack of the item (one it is sold in): `qty` counts packs and a typed `price`
   * is one pack's. The line is kept in the base unit (lib/sales/sale-pricing.ts).
   */
  packUnitId: recordId.nullish(),
  qty: z.number().finite("The quantity must be a number").positive("The quantity must be above 0"),
  /** A price typed over the catalogue's (needs `pos.price_override`, within its limit). */
  price: z.number().finite().min(0, "Cannot be negative").nullish(),
  lineDiscount: z.object({ type: z.enum(["percent", "amount"]), value: z.number().finite().min(0, "Cannot be negative") }).nullish(),
  note: text(1000).nullish(),
  /**
   * Posmic D-817 (the 7 Dec catering QA, C10): printed in the product's name's place (a catering event's "Wedding Deluxe (per
   * guest) — Holud, 20 Dec"); none: the product's name.
   */
  label: text(200).nullish(),
  /** A combo line: the items the form showed it as; the server prices from its own recipe. */
  combo: z
    .object({
      items: z
        .array(z.object({ productId: recordId, variantId: recordId.nullish(), qty: z.number().finite().positive() }))
        .max(100)
        .nullish(),
    })
    .nullish(),
});

export const QuotationInputSchema = z.object({
  locationId: recordId,
  /** A customer from the list; or none, and `customer` names a walk-in (P2). */
  customerId: recordId.nullish(),
  customer: z
    .object({
      name: text(200).min(1, "Enter the customer's name"),
      phone: text(40).nullish(),
      email: z.string().trim().max(320).email("Enter a valid email").nullish().or(z.literal("")),
      address: text(1000).nullish(),
      taxId: text(50).nullish(),
    })
    .nullish(),
  salespersonId: recordId.nullish(),
  /** The last day it holds (YYYY-MM-DD); absent: Settings → Quotations' days from today. */
  validUntil: day.nullish(),
  discount: z
    .object({
      type: z.enum(["percent", "amount"]),
      value: z.number().finite().min(0, "Cannot be negative"),
      reason: text(500).nullish(),
      note: text(1000).nullish(),
    })
    .nullish(),
  taxExempt: z.object({ reason: z.string().max(200), reference: z.string().max(120).optional() }).nullish(),
  /** Printed for the customer. */
  note: text(2000).nullish(),
  /** Staff only. */
  internalNote: text(2000).nullish(),
  /** Absent on a new one: Settings → Quotations' terms. */
  terms: text(4000).nullish(),
  lines: z.array(QuotationLineInputSchema).min(1, "Add at least one line").max(MAX_SALE_LINES),
});
export type QuotationInput = z.infer<typeof QuotationInputSchema>;

export const CreateQuotationSchema = QuotationInputSchema.extend({
  /** Mark it sent at once ("Save and send"). */
  send: z.boolean().default(false),
});
export type CreateQuotationInput = z.infer<typeof CreateQuotationSchema>;

export const QuotationDeclineSchema = z.object({ reason: text(500).nullish() });
export const QuotationExtendSchema = z.object({ validUntil: day });
export const QuotationNoteSchema = z.object({ note: text(500).nullish() });

/** The list's tabs: a stored status, `expired` (read), `open` (draft, sent or accepted and not expired), `closed` (declined or cancelled). */
export const QUOTATION_LIST_TABS = ["all", "open", "draft", "sent", "accepted", "expired", "converted", "declined", "cancelled", "closed"] as const;
export type QuotationListTab = (typeof QUOTATION_LIST_TABS)[number];

export const QuotationListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  /** The number, the customer's name or phone or email. */
  search: z.string().trim().max(60).optional(),
  status: z.enum(QUOTATION_LIST_TABS).default("all"),
  location: recordId.optional(),
  customerId: recordId.optional(),
  /** The period picker's value (lib/dates/date-filter.ts), on the business's calendar, against the issue day. */
  date: z.string().trim().max(40).optional(),
  sortBy: z.enum(["number", "customer", "total", "issuedOn", "validUntil"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});
export type QuotationListQuery = z.infer<typeof QuotationListQuerySchema>;

// ---------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------

interface SessionUserLike {
  id: string;
  name?: string | null;
  email?: string | null;
  isOwner?: boolean | null;
  roleSlug?: string | null;
  permissions: readonly string[];
  locationIds?: readonly string[];
  registerIds?: readonly string[];
}

export interface QuotationViewer {
  userId: string;
  name: string;
  isOwner: boolean;
  scope: LocationScope;
  permissions: readonly string[];
}

export interface QuotationActor extends QuotationViewer {
  audit: AuditContext;
}

export function quotationViewerOf(user: SessionUserLike): QuotationViewer {
  return {
    userId: user.id,
    name: user.name?.trim() || user.email || "",
    isOwner: user.isOwner === true,
    scope: scopeOf({ isOwner: user.isOwner === true, locationIds: user.locationIds ?? [], registerIds: user.registerIds ?? [] }),
    permissions: user.permissions,
  };
}

export function quotationActorOf(request: NextRequest, session: { user: SessionUserLike }): QuotationActor {
  return {
    ...quotationViewerOf(session.user),
    audit: createAuditContext(request, {
      user: { id: session.user.id, email: session.user.email ?? undefined, isOwner: session.user.isOwner ?? undefined, roleSlug: session.user.roleSlug ?? undefined },
    }),
  };
}

/** The caller's key on a create, made theirs: two users' keys never collide. */
export function quotationRequestKey(userId: string, key: string | null | undefined): string | undefined {
  const trimmed = key?.trim();
  return trimmed ? `${userId}:${trimmed}`.slice(0, 200) : undefined;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export interface QuotationLineView extends QuotationLineRecord {
  /** P3, for information only: what the branch holds of it now (null: a combo, a service, or an item it keeps no count of). */
  onHand: number | null;
}

export interface QuotationView extends Omit<QuotationRecord, "lines" | "requestKey"> {
  /** The status a list shows: the stored one, or `expired` (P6). */
  listStatus: QuotationListStatus;
  expired: boolean;
  /** The business's today, which `expired` is read against. */
  today: string;
  location: { id: string; name: string };
  salesperson: { id: string; name: string } | null;
  createdByName: string;
  convertedSale: { id: string; number: string } | null;
  lines: QuotationLineView[];
  /** What this viewer may do with it now. */
  can: Record<QuotationAction, boolean>;
}

export interface QuotationListRow {
  id: string;
  number: string;
  revision: number;
  status: QuotationStatus;
  listStatus: QuotationListStatus;
  issuedOn: string;
  validUntil: string;
  /** Days left before it expires (0: its last day is today); null once it is not open or has expired. */
  daysLeft: number | null;
  customer: { id: string | null; name: string; phone: string | null; email: string | null };
  salesperson: { id: string; name: string } | null;
  location: { id: string; name: string };
  currency: string;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  lines: number;
  convertedSale: { id: string; number: string } | null;
  createdAt: string;
  updatedAt: string;
}

const CHANGED = "This quotation was changed by someone else. Reload it and try again.";

const todayOf = (settings: ISettingsData, now = new Date()) => businessDay(now, resolveTimeZone(settings.general?.timezone));

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

async function nameOf(table: "users" | "locations", id: string | null): Promise<string> {
  if (!id) return "";
  if (table === "users") {
    const [row] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, id)).limit(1);
    return row?.name || row?.email || "";
  }
  const [row] = await db.select({ name: locations.name }).from(locations).where(eq(locations._id, id)).limit(1);
  return row?.name ?? "";
}

/** What the branch holds of each stock line's item now (P3). */
async function onHandAt(locationId: string, lines: readonly QuotationLineRecord[]): Promise<Map<string, number>> {
  const stocked = lines.filter((line) => line.kind === "stock");
  if (stocked.length === 0) return new Map();
  const rows = await db
    .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
    .from(stockLevels)
    .where(and(eq(stockLevels.locationId, locationId), inArray(stockLevels.productId, [...new Set(stocked.map((line) => line.productId))])));
  return new Map(rows.map((row) => [`${row.productId}|${row.variantId ?? ""}`, row.onHand]));
}

async function viewQuotation(record: QuotationRecord, viewer: QuotationViewer, today: string): Promise<QuotationView> {
  const [locationName, salespersonName, createdByName, sale, levels, tracked] = await Promise.all([
    nameOf("locations", record.locationId),
    nameOf("users", record.salespersonId),
    nameOf("users", record.createdBy),
    record.convertedSaleId
      ? db.select({ number: sales.number }).from(sales).where(eq(sales._id, record.convertedSaleId)).limit(1)
      : Promise.resolve([] as Array<{ number: string }>),
    onHandAt(record.locationId, record.lines),
    record.lines.length
      ? db
          .select({ _id: products._id })
          .from(products)
          .where(and(inArray(products._id, [...new Set(record.lines.map((line) => line.productId))]), eq(products.trackStock, true)))
      : Promise.resolve([] as Array<{ _id: string }>),
  ]);
  const counted = new Set(tracked.map((row) => row._id));
  const allowed = new Set(allowedQuotationActions(record, viewer.isOwner ? [...viewer.permissions, ...ALL_ACTION_KEYS] : viewer.permissions, today));
  const { lines, requestKey: _requestKey, ...header } = record;
  return {
    ...header,
    listStatus: quotationListStatus(record, today),
    expired: isQuotationExpired(record, today),
    today,
    location: { id: record.locationId, name: locationName },
    salesperson: record.salespersonId ? { id: record.salespersonId, name: salespersonName } : null,
    createdByName,
    convertedSale: record.convertedSaleId ? { id: record.convertedSaleId, number: sale[0]?.number ?? "" } : null,
    lines: lines.map((line) => ({
      ...line,
      onHand: line.kind === "stock" && counted.has(line.productId) ? (levels.get(`${line.productId}|${line.variantId ?? ""}`) ?? 0) : null,
    })),
    can: Object.fromEntries(QUOTATION_ACTIONS.map((action) => [action, allowed.has(action)])) as Record<QuotationAction, boolean>,
  };
}

/** An owner holds every key, whatever their session lists. */
const ALL_ACTION_KEYS = [...new Set(Object.values(QUOTATION_ACTION_PERMISSIONS).flat())];

function holds(viewer: Pick<QuotationViewer, "isOwner" | "permissions">, key: string): boolean {
  return viewer.isOwner || hasPermission(viewer.permissions, key);
}

/** The quotation, if quotations are on and this viewer works at its branch (404 otherwise). */
async function loadVisible(id: string, viewer: QuotationViewer): Promise<QuotationRecord> {
  const record = await loadQuotation(id);
  if (!record || !canAccessLocation(viewer.scope, record.locationId)) throw new NotFoundError("Quotation");
  return record;
}

/** A rule's no, as the API answers it: 409 with its words. */
function ruled<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof QuotationRuleError) {
      if (error.code === "QUOTATION_DATE") throw new ValidationError({ validUntil: [error.message] });
      const conflict = new ConflictError(error.message);
      conflict.code = error.code;
      throw conflict;
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Pricing a quotation
// ---------------------------------------------------------------------------

interface PricedQuotation {
  priced: PricedSale<PriceSaleLineInput>;
  lines: NewQuotationRecord["lines"];
}

const PRICE_SOURCE: Record<LinePriceSource, QuotationPriceSource> = {
  list: "catalogue",
  group_price: "group",
  group_discount: "group",
  typed: "typed",
  // A quotation is never priced from another one's prices; kept for the type.
  quoted: "catalogue",
};

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

/** P7: what the person may not do alone is refused; nobody approves with a PIN in the back office. */
function refuseNeeds(needs: readonly ApprovalNeed[]): void {
  if (needs.length === 0) return;
  const message = `${needs.map((need) => need.message).join(". ")}. Ask a colleague who may give more to save this quotation.`;
  const error = needs[0]!.status === 400 ? new ValidationError(message) : new AuthorizationError(message);
  error.code = "QUOTATION_OVER_LIMIT";
  error.details = { actions: [...new Set(needs.map((need) => need.action))], permissions: [...new Set(needs.map((need) => need.permission))] };
  throw error;
}

/** Posmic D-817 (C10): a line's own label, else the product's name. */
const lineNameOf = (line: { label?: string | null }, productName: string): string => {
  const label = typeof line.label === "string" ? line.label.trim() : "";
  return label ? label.slice(0, 200) : productName;
};

/** P13: a gift card is sold at the POS on its own, never quoted. */
async function refuseGiftCards(lines: readonly { productId: string }[]): Promise<void> {
  const ids = [...new Set(lines.map((line) => line.productId.toLowerCase()))];
  const [found] = await db
    .select({ name: products.name })
    .from(products)
    .where(and(inArray(products._id, ids), eq(products.kind, "gift_card")))
    .limit(1);
  if (found) throw new ValidationError(`${found.name}: a gift card cannot go on a quotation; it is sold at the POS`);
}

/**
 * The lines priced as a sale would price them, by the person writing the
 * quotation, and turned into the quotation's own lines: one per cart line, a
 * combo as one line with its parts' sums (§4.2).
 */
async function priceQuotation(
  input: Pick<QuotationInput, "locationId" | "lines" | "discount" | "taxExempt">,
  customer: CustomerSaleView | null,
  actor: QuotationViewer,
  settings: ISettingsData,
  now: Date,
): Promise<PricedQuotation> {
  await refuseGiftCards(input.lines);
  const priced = await priceSaleLines({
    channel: "backoffice",
    locationId: input.locationId,
    customer,
    lines: input.lines,
    discount: input.discount ?? null,
    taxExempt: input.taxExempt ?? null,
    operator: { id: actor.userId, isOwner: actor.isOwner, permissions: [...actor.permissions] },
    settings,
    now,
  });
  refuseNeeds(priced.needs);
  const { currency, totals, stored, sold, combos } = priced;
  const lines = priced.priced.map(({ item, line, source }, cartIndex): NewQuotationRecord["lines"][number] => {
    const indexes = sold.flatMap((entry, index) => (entry.cartIndex === cartIndex ? [index] : []));
    const taxAmount = quantizeToCurrency(
      indexes.reduce((sum, index) => sum + (totals.lineTaxes[index] ?? 0), 0),
      currency,
    );
    const rate = (index: number) => Math.round((totals.lineRates[index] ?? 0) * 100 * 10_000) / 10_000;
    const common = {
      productId: item.productId,
      variantId: item.variantId ?? null,
      name: lineNameOf(line, item.name),
      sku: item.sku ?? null,
      unitSymbol: item.unit.symbol,
      unitDecimals: item.unit.decimals,
      qty: line.qty,
      priceSource: PRICE_SOURCE[source],
      taxAmount,
      note: line.note?.trim() ? line.note.trim().slice(0, 1000) : null,
    };
    const combo = combos.get(cartIndex);
    if (!combo) {
      const index = indexes[0]!;
      const storedLine = stored.lines[index]!;
      const group = item.chargeTax ? item.taxGroup : null;
      return {
        ...common,
        kind: item.kind === "service" ? "service" : "stock",
        unitPrice: storedLine.price,
        lineDiscount: storedLine.lineDiscount ? { type: storedLine.lineDiscount.type, value: storedLine.lineDiscount.value, amount: storedLine.lineDiscount.amount } : null,
        taxGroup: group ? { id: group.id, name: group.name, rate: rate(index) } : null,
        amount: roundMoney(storedLine.price * line.qty - (storedLine.lineDiscount?.amount ?? 0)),
        combo: null,
      };
    }
    // A combo: its parts' sums. What came off on top of its own price is its line discount; its own saving is its price.
    const amount = roundMoney(
      indexes.reduce((sum, index) => sum + stored.lines[index]!.price * sold[index]!.qty - (stored.lines[index]!.lineDiscount?.amount ?? 0), 0),
    );
    const extra = quantizeToCurrency(
      indexes.reduce((sum, index) => sum + (stored.lines[index]!.lineDiscount?.extra ?? 0), 0),
      currency,
    );
    const groups = new Set(indexes.map((index) => (sold[index]!.item.chargeTax ? (sold[index]!.item.taxGroup?.id ?? "") : "")));
    const firstPart = sold[indexes[0]!]!.item;
    const sharedGroup = groups.size === 1 && firstPart.chargeTax ? firstPart.taxGroup : null;
    return {
      ...common,
      kind: "combo",
      unitPrice: round6((amount + extra) / line.qty),
      lineDiscount: line.lineDiscount && extra > 0 ? { type: line.lineDiscount.type, value: line.lineDiscount.value, amount: extra } : null,
      taxGroup: sharedGroup ? { id: sharedGroup.id, name: sharedGroup.name, rate: rate(indexes[0]!) } : null,
      amount,
      combo: {
        comboId: combo.item.productId,
        priceMode: combo.priceMode,
        ...(combo.percentOff !== undefined ? { percentOff: combo.percentOff } : {}),
        parts: combo.parts.map((part) => ({ productId: part.item.productId, variantId: part.item.variantId ?? null, qty: part.qtyEach, price: part.price })),
      },
    };
  });
  return { priced, lines };
}

/** The money a priced quotation stores (§4.2): as a sale stores it, net of tax when prices include it; no cash rounding (no tender yet). */
function quotationAmounts(priced: PricedSale<PriceSaleLineInput>) {
  return {
    currency: priced.currency,
    pricesIncludeTax: priced.totals.inclusive,
    subtotal: priced.stored.subtotal,
    discountTotal: priced.stored.discount,
    taxTotal: priced.totals.tax,
    rounding: 0,
    total: priced.totals.total,
    discount: priced.discount
      ? {
          type: priced.discount.type,
          value: priced.discount.value,
          ...(priced.discount.reason?.trim() ? { reason: priced.discount.reason.trim().slice(0, 500) } : {}),
          ...(priced.discount.note?.trim() ? { note: priced.discount.note.trim().slice(0, 1000) } : {}),
        }
      : null,
    taxExemption: priced.taxExemption ? { ...priced.taxExemption } : null,
  };
}

/** Who the quotation is for: a customer from the list (their details as they stand now), or a walk-in named by hand (P2). */
async function customerFor(input: Pick<QuotationInput, "customerId" | "customer">): Promise<{
  customer: CustomerSaleView | null;
  snapshot: Pick<QuotationRecord, "customerId" | "customerName" | "customerPhone" | "customerEmail" | "customerAddress" | "customerTaxId">;
}> {
  const typed = input.customer;
  const clean = (value: string | null | undefined, max: number) => (value?.trim() ? value.trim().slice(0, max) : null);
  if (input.customerId) {
    const customer = await findCustomerForSale(input.customerId);
    if (!customer) throw new ValidationError({ customerId: ["Customer not found"] });
    if (!customer.isActive) throw new ValidationError({ customerId: ["This customer is archived"] });
    const [row] = await db.select({ address: customers.address }).from(customers).where(eq(customers._id, customer.id)).limit(1);
    return {
      customer,
      snapshot: {
        customerId: customer.id,
        customerName: customer.name.slice(0, 200),
        customerPhone: clean(typed?.phone, 40) ?? clean(customer.phone, 40),
        customerEmail: clean(typed?.email, 320)?.toLowerCase() ?? clean(customer.email, 320)?.toLowerCase() ?? null,
        customerAddress: clean(typed?.address, 1000) ?? clean(formatPartyAddress(row?.address ?? null), 1000),
        customerTaxId: clean(typed?.taxId, 50) ?? clean(customer.taxId, 50),
      },
    };
  }
  if (!typed?.name?.trim()) throw new ValidationError({ customer: ["Choose a customer, or enter the name and a phone or email"] });
  const phone = clean(typed.phone, 40);
  const email = clean(typed.email, 320)?.toLowerCase() ?? null;
  if (!phone && !email) throw new ValidationError({ "customer.phone": ["Enter the customer's phone or email"] });
  return {
    customer: null,
    snapshot: {
      customerId: null,
      customerName: typed.name.trim().slice(0, 200),
      customerPhone: phone,
      customerEmail: email,
      customerAddress: clean(typed.address, 1000),
      customerTaxId: clean(typed.taxId, 50),
    },
  };
}

async function requireBranch(locationId: string, actor: QuotationViewer): Promise<void> {
  if (!canAccessLocation(actor.scope, locationId)) throw new AuthorizationError("You do not have access to this branch");
  const [branch] = await db.select({ isActive: locations.isActive }).from(locations).where(eq(locations._id, locationId.toLowerCase())).limit(1);
  if (!branch || branch.isActive === false) throw new NotFoundError("Branch");
}

/** The salesperson, when one is named: someone who works at the branch (Settings → POS may ask for one). */
async function salespersonFor(id: string | null | undefined, locationId: string, settings: ISettingsData): Promise<string | null> {
  const { salespersonMode } = normalizePosSettings(settings.pos);
  return resolveSalesperson(id, { mode: salespersonMode === "required" ? "required" : "optional", locationId, offlineReplay: false });
}

const optionalText = (value: string | null | undefined, max: number) => (value?.trim() ? value.trim().slice(0, max) : null);

function assertMay(actor: Pick<QuotationViewer, "isOwner" | "permissions">, action: QuotationAction): void {
  if (!QUOTATION_ACTION_PERMISSIONS[action].every((key) => holds(actor, key))) {
    throw new AuthorizationError(action === "cancel" ? "You cannot cancel quotations" : "You cannot change quotations");
  }
}

// ---------------------------------------------------------------------------
// Create, edit
// ---------------------------------------------------------------------------

async function quotationByRequestKey(requestKey: string): Promise<QuotationRecord | null> {
  const [row] = await db.select({ _id: quotations._id }).from(quotations).where(eq(quotations.requestKey, requestKey)).limit(1);
  return row ? loadQuotation(row._id) : null;
}

/** A new quotation: a draft, or sent at once. A retry with the same key gets the first one back. */
export async function createQuotation(input: CreateQuotationInput & { requestKey?: string }, actor: QuotationActor): Promise<QuotationView> {
  const settings = await getSettingsLean();
  await assertQuotationsOn(settings);
  if (!holds(actor, "quotations.create")) throw new AuthorizationError("You cannot create quotations");
  const now = new Date();
  const today = todayOf(settings, now);
  if (input.requestKey) {
    const existing = await quotationByRequestKey(input.requestKey);
    if (existing) return viewQuotation(existing, actor, today);
  }
  await requireBranch(input.locationId, actor);
  const quotationSettings = normalizeQuotationSettings(settings.quotations);
  const { customer, snapshot } = await customerFor(input);
  const salespersonId = await salespersonFor(input.salespersonId, input.locationId, settings);
  const validUntil = input.validUntil
    ? ruled(() => checkValidUntil(input.validUntil!, { issuedOn: today, from: today }))
    : defaultValidUntil(today, quotationSettings.validityDays);
  const { priced, lines } = await priceQuotation(input, customer, actor, settings, now);
  const number = await nextDocumentNumberFor("quotation", { seedFrom: { column: quotations.number }, locationId: input.locationId, settings });
  const who = { userId: actor.userId, name: actor.name };
  const events = [quotationEvent("created", now, who, { revision: 1 })];
  if (input.send) events.push(quotationEvent("sent", now, who, { revision: 1 }));

  const record: NewQuotationRecord = {
    number,
    revision: 1,
    status: input.send ? "sent" : "draft",
    locationId: input.locationId.toLowerCase(),
    ...snapshot,
    salespersonId,
    createdBy: actor.userId,
    approvedBy: null,
    issuedOn: today,
    validUntil,
    ...quotationAmounts(priced),
    note: optionalText(input.note, 2000),
    internalNote: optionalText(input.internalNote, 2000),
    terms: input.terms === undefined ? optionalText(quotationSettings.terms, 4000) : optionalText(input.terms, 4000),
    events,
    sentAt: input.send ? now : null,
    acceptedAt: null,
    declinedAt: null,
    convertedAt: null,
    cancelledAt: null,
    convertedSaleId: null,
    requestKey: input.requestKey ?? null,
    lines,
  };
  let saved: QuotationRecord;
  try {
    saved = await withTransaction("sales.quotation.create", (tx) => insertQuotation(tx, record));
  } catch (error) {
    if (input.requestKey && isUniqueViolation(error)) {
      const winner = await quotationByRequestKey(input.requestKey);
      if (winner) return viewQuotation(winner, actor, today);
    }
    throw error;
  }
  await auditCreate(
    actor.audit,
    "quotation",
    saved._id,
    { number: saved.number, customer: saved.customerName, status: saved.status, total: saved.total, currency: saved.currency, lines: saved.lines.length, validUntil: saved.validUntil },
    saved.number,
  );
  return viewQuotation(saved, actor, today);
}

/**
 * Edits a quotation (P9): a draft in place; a sent or accepted one goes back
 * to draft with its revision raised, and its history says so. Its lines are
 * priced again, as they stand today.
 */
export async function updateQuotation(id: string, input: QuotationInput, actor: QuotationActor): Promise<QuotationView> {
  const settings = await getSettingsLean();
  await assertQuotationsOn(settings);
  const current = await loadVisible(id, actor);
  const now = new Date();
  const today = todayOf(settings, now);
  ruled(() => assertQuotationAction("edit", current, today));
  assertMay(actor, "edit");
  await requireBranch(input.locationId, actor);
  const { customer, snapshot } = await customerFor(input);
  const salespersonId = await salespersonFor(input.salespersonId, input.locationId, settings);
  const validUntil = input.validUntil
    ? input.validUntil === current.validUntil
      ? current.validUntil
      : ruled(() => checkValidUntil(input.validUntil!, { issuedOn: current.issuedOn, from: today }))
    : current.validUntil;
  const { priced, lines } = await priceQuotation(input, customer, actor, settings, now);
  const revision = revisionAfterEdit(current);
  const raised = revision !== current.revision;

  const saved = await withTransaction("sales.quotation.edit", async (tx) => {
    const locked = await lockQuotation(tx, current._id);
    if (!locked || locked.status !== current.status || locked.revision !== current.revision) return null;
    await tx
      .update(quotations)
      .set({
        revision,
        status: "draft",
        locationId: input.locationId.toLowerCase(),
        ...snapshot,
        salespersonId,
        validUntil,
        ...quotationAmounts(priced),
        note: optionalText(input.note, 2000),
        internalNote: optionalText(input.internalNote, 2000),
        terms: input.terms === undefined ? current.terms : optionalText(input.terms, 4000),
        ...(raised
          ? { events: sql`${quotations.events} || ${JSON.stringify([quotationEvent("edited", now, { userId: actor.userId, name: actor.name }, { revision })])}::jsonb` }
          : {}),
        updatedAt: now,
      })
      .where(eq(quotations._id, current._id));
    await replaceQuotationLines(tx, current._id, lines);
    return loadQuotation(current._id, tx);
  });
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "quotation",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      before: { status: current.status, revision: current.revision, total: current.total, lines: current.lines.length },
      after: { status: saved.status, revision: saved.revision, total: saved.total, lines: saved.lines.length },
      summary: raised
        ? `Edited quotation ${saved.number}: ${current.status} → draft, revision ${current.revision} → ${saved.revision}`
        : `Edited draft quotation ${saved.number}`,
    },
  });
  return viewQuotation(saved, actor, today);
}

// ---------------------------------------------------------------------------
// Send, accept, decline, extend, cancel
// ---------------------------------------------------------------------------

type StatusAction = "send" | "accept" | "decline" | "cancel";

const STATUS_TARGET: Record<StatusAction, { status: QuotationStatus; event: "sent" | "accepted" | "declined" | "cancelled" }> = {
  send: { status: "sent", event: "sent" },
  accept: { status: "accepted", event: "accepted" },
  decline: { status: "declined", event: "declined" },
  cancel: { status: "cancelled", event: "cancelled" },
};

/** BT port wave 3: exported for the B2B portal (posmic `transitionQuotation`). */
export async function transitionQuotation(id: string, action: StatusAction, actor: QuotationActor, words: { reason?: string | null; note?: string | null } = {}): Promise<QuotationView> {
  return transition(id, action, actor, words);
}

async function transition(id: string, action: StatusAction, actor: QuotationActor, words: { reason?: string | null; note?: string | null } = {}): Promise<QuotationView> {
  const settings = await getSettingsLean();
  await assertQuotationsOn(settings);
  const current = await loadVisible(id, actor);
  const now = new Date();
  const today = todayOf(settings, now);
  ruled(() => assertQuotationAction(action, current, today));
  assertMay(actor, action);
  const { status, event } = STATUS_TARGET[action];
  const reason = optionalText(words.reason, 500);
  const note = optionalText(words.note, 500);
  // Catering port (posmic BT C1, D-805): a catering event's quotation accepted writes the event's terms, in the status write's transaction.
  const saved = await withTransaction("quotations:transition", async (tx) => {
    const moved = await setQuotationStatus(tx, current._id, status, {
      at: now,
      from: [current.status],
      event: quotationEvent(event, now, { userId: actor.userId, name: actor.name }, {
        revision: current.revision,
        ...(reason ? { reason } : {}),
        ...(note ? { note } : {}),
      }),
    });
    const after = moved ? await loadQuotation(current._id, tx) : null;
    if (after && action === "accept") await cateringQuotationAcceptedInTx(tx, after, actor);
    return after;
  });
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "quotation",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      before: { status: current.status },
      after: { status },
      summary: `Quotation ${saved.number}: ${current.status} → ${status}${reason ? ` (${reason})` : note ? ` (${note})` : ""}`,
    },
  });
  return viewQuotation(saved, actor, today);
}

/** The customer has it (printed, emailed or handed over). */
export const sendQuotation = (id: string, actor: QuotationActor) => transition(id, "send", actor);
/** The customer said yes. */
export const acceptQuotation = (id: string, actor: QuotationActor) => transition(id, "accept", actor);
/** The customer said no, and why if they said. */
export const declineQuotation = (id: string, actor: QuotationActor, reason?: string | null) => transition(id, "decline", actor, { reason });
/** Withdrawn before it was sold. */
export const cancelQuotation = (id: string, actor: QuotationActor, note?: string | null) => transition(id, "cancel", actor, { note });

/** A new last day, nothing else (P9): the prices stay; an expired quotation is open again. */
export async function extendQuotation(id: string, validUntil: string, actor: QuotationActor): Promise<QuotationView> {
  const settings = await getSettingsLean();
  await assertQuotationsOn(settings);
  const current = await loadVisible(id, actor);
  const now = new Date();
  const today = todayOf(settings, now);
  ruled(() => assertQuotationAction("extend", current, today));
  assertMay(actor, "extend");
  const day = ruled(() => checkValidUntil(validUntil, { issuedOn: current.issuedOn, from: today, current: current.validUntil }));
  if (day < today) throw new ValidationError({ validUntil: ["Choose today or a later day"] });
  const entry = quotationEvent("extended", now, { userId: actor.userId, name: actor.name }, {
    revision: current.revision,
    fromValidUntil: current.validUntil,
    toValidUntil: day,
  });
  const [row] = await db
    .update(quotations)
    .set({ validUntil: day, events: sql`${quotations.events} || ${JSON.stringify([entry])}::jsonb`, updatedAt: now })
    .where(and(eq(quotations._id, current._id), eq(quotations.status, current.status), eq(quotations.validUntil, current.validUntil)))
    .returning({ _id: quotations._id });
  const saved = row ? await loadQuotation(row._id) : null;
  if (!saved) throw new ConflictError(CHANGED);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "quotation",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      before: { validUntil: current.validUntil },
      after: { validUntil: day },
      fields: ["validUntil"],
      summary: `Extended quotation ${saved.number}: valid until ${current.validUntil} → ${day}`,
    },
  });
  return viewQuotation(saved, actor, today);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getQuotation(id: string, viewer: QuotationViewer): Promise<QuotationView> {
  const settings = await getSettingsLean();
  await assertQuotationsOn(settings);
  return viewQuotation(await loadVisible(id, viewer), viewer, todayOf(settings));
}

const OPEN = [...OPEN_QUOTATION_STATUSES];

/** The quotations the list's filters ask for, at the viewer's branches: the list and its export read the same set. */
export function quotationListFilter(
  query: Pick<QuotationListQuery, "status" | "search" | "location" | "customerId" | "date">,
  viewer: Pick<QuotationViewer, "scope">,
  context: { today: string; timezone: string; now?: Date },
): SQL | undefined {
  const ids = viewer.scope.locationIds;
  const conditions: Array<SQL | undefined> = [];
  if (query.location) conditions.push(ids !== null && !ids.includes(query.location.toLowerCase()) ? sql`false` : eq(quotations.locationId, query.location.toLowerCase()));
  else if (ids !== null) conditions.push(ids.length === 0 ? sql`false` : inArray(quotations.locationId, ids.map((id) => id.toLowerCase())));
  const days = businessDaysOf(query.date, context.now ?? new Date(), context.timezone);
  if (days) conditions.push(and(gte(quotations.issuedOn, days.from), lt(quotations.issuedOn, addDays(days.to, 1))));
  const live = gte(quotations.validUntil, context.today);
  switch (query.status) {
    case "all":
      break;
    case "open":
      conditions.push(inArray(quotations.status, OPEN), live);
      break;
    case "expired":
      conditions.push(inArray(quotations.status, OPEN), lt(quotations.validUntil, context.today));
      break;
    case "draft":
    case "sent":
    case "accepted":
      // An expired one is under Expired, not its stored status (P6).
      conditions.push(eq(quotations.status, query.status), live);
      break;
    case "closed":
      conditions.push(inArray(quotations.status, ["declined", "cancelled"]));
      break;
    default:
      conditions.push(eq(quotations.status, query.status));
  }
  if (query.customerId) conditions.push(eq(quotations.customerId, query.customerId.toLowerCase()));
  if (query.search) {
    const pattern = likeContains(query.search);
    conditions.push(
      or(ilike(quotations.number, pattern), ilike(quotations.customerName, pattern), ilike(quotations.customerPhone, pattern), ilike(quotations.customerEmail, pattern)),
    );
  }
  return and(...conditions);
}

/** The columns a list row and an export row read, with the branch, the salesperson and the sale beside them. */
export const QUOTATION_LIST_COLUMNS = {
  _id: quotations._id,
  number: quotations.number,
  revision: quotations.revision,
  status: quotations.status,
  issuedOn: quotations.issuedOn,
  validUntil: quotations.validUntil,
  customerId: quotations.customerId,
  customerName: quotations.customerName,
  customerPhone: quotations.customerPhone,
  customerEmail: quotations.customerEmail,
  salespersonId: quotations.salespersonId,
  salespersonName: users.name,
  locationId: quotations.locationId,
  locationName: locations.name,
  currency: quotations.currency,
  subtotal: quotations.subtotal,
  discountTotal: quotations.discountTotal,
  taxTotal: quotations.taxTotal,
  total: quotations.total,
  convertedSaleId: quotations.convertedSaleId,
  convertedSaleNumber: sales.number,
  createdAt: quotations.createdAt,
  updatedAt: quotations.updatedAt,
  lineCount: sql<number>`(select count(*)::int from ${quotationLines} where ${quotationLines.quotationId} = ${quotations._id})`,
};

type QuotationListColumns = Awaited<ReturnType<typeof selectQuotationRows>>[number];

/** The list's read: the columns joined to their names. */
export function selectQuotationRows() {
  return db
    .select(QUOTATION_LIST_COLUMNS)
    .from(quotations)
    .innerJoin(locations, eq(locations._id, quotations.locationId))
    .leftJoin(users, eq(users.id, quotations.salespersonId))
    .leftJoin(sales, eq(sales._id, quotations.convertedSaleId));
}

export function quotationListRow(row: QuotationListColumns, today: string): QuotationListRow {
  const listStatus = quotationListStatus(row, today);
  const open = OPEN.includes(row.status) && listStatus !== "expired";
  return {
    id: row._id,
    number: row.number,
    revision: row.revision,
    status: row.status,
    listStatus,
    issuedOn: row.issuedOn,
    validUntil: row.validUntil,
    daysLeft: open ? daysBetween(today, row.validUntil) : null,
    customer: { id: row.customerId ?? null, name: row.customerName, phone: row.customerPhone ?? null, email: row.customerEmail ?? null },
    salesperson: row.salespersonId ? { id: row.salespersonId, name: row.salespersonName ?? "" } : null,
    location: { id: row.locationId, name: row.locationName },
    currency: row.currency,
    subtotal: row.subtotal,
    discountTotal: row.discountTotal,
    taxTotal: row.taxTotal,
    total: row.total,
    lines: row.lineCount,
    convertedSale: row.convertedSaleId ? { id: row.convertedSaleId, number: row.convertedSaleNumber ?? "" } : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** What the list's read is sorted by: a clicked column, else the newest first. */
export function quotationListOrder(query: Pick<QuotationListQuery, "sortBy" | "sortOrder">): SQL[] {
  return listOrder(
    query,
    {
      number: naturalSortKey(quotations.number),
      customer: naturalSortKey(quotations.customerName),
      total: quotations.total,
      issuedOn: quotations.issuedOn,
      validUntil: quotations.validUntil,
    },
    [desc(quotations.issuedOn), desc(quotations.createdAt), desc(quotations._id)],
  );
}

/** The business's today and its time zone, for the list's expiry and its Date filter. */
export async function quotationListContext(): Promise<{ today: string; timezone: string; settings: ISettingsData }> {
  const settings = await getSettingsLean();
  const timezone = resolveTimeZone(settings.general?.timezone);
  return { today: businessDay(new Date(), timezone), timezone, settings };
}

export async function listQuotations(query: QuotationListQuery, viewer: QuotationViewer): Promise<ListResult<QuotationListRow> & { today: string }> {
  const context = await quotationListContext();
  await assertQuotationsOn(context.settings);
  const where = quotationListFilter(query, viewer, context);
  const [rows, [{ total }]] = await Promise.all([
    selectQuotationRows()
      .where(where)
      .orderBy(...quotationListOrder(query))
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ total: count() }).from(quotations).where(where) as Promise<Array<{ total: number }>>,
  ]);
  return { ...listResult(rows.map((row) => quotationListRow(row, context.today)), query.page, query.limit, total), today: context.today };
}

/** A customer's quotations, newest first, for their page's tab (at the viewer's branches). */
export async function listCustomerQuotations(customerId: string, viewer: QuotationViewer, limit = 50): Promise<QuotationListRow[]> {
  if (!isValidId(customerId)) return [];
  const result = await listQuotations({ page: 1, limit: Math.min(100, limit), status: "all", customerId: customerId.toLowerCase() }, viewer);
  return result.items;
}
