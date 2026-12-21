import "server-only";

import { asc, eq } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { NotFoundError } from "@/lib/api/errors";
import { parsePageQuery } from "@/lib/api/validate";
import type { AuthUser } from "@/lib/auth/auth";
import { findCustomerForSale } from "@/lib/customers/customers";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { customerPricingOf } from "@/lib/customers/group-pricing";
import { isEmailDeliveryConfigured } from "@/lib/email/email";
import { isValidId } from "@/lib/ids";
import { quotationPrintKit, type QuotationPrintKit } from "@/lib/invoice-templates/print-kit";
import { db } from "@/lib/pg/client";
import { quotations, saleCombos, saleLines, sales } from "@/lib/pg/schema";
import { listPOSProducts } from "@/lib/pos/list-products";
import { branchOptions, type BranchOption } from "@/lib/sales/sale-screens";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { normalizeQuotationSettings } from "@/lib/settings/sections/quotations";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { quotedShelfPrice } from "./quotation-convert";
import { defaultValidUntil } from "./quotation-rules";
import { quotationFormLines, quotedVsSold, type QuotationFormLine, type QuotedVsSoldRow } from "./quotation-screens";
import { eventBadgeOfQuotation } from "@/lib/catering/events/event-terms";
import { quotationsOn } from "./quotation-switch";
import type { QuotationRecord } from "./quotation-types";
import {
  getQuotation,
  listQuotations,
  QuotationListQuerySchema,
  quotationListContext,
  quotationViewerOf,
  type QuotationListRow,
  type QuotationView,
} from "./quotations";

/**
 * What the quotation pages (app/[locale]/(app)/sales/quotations,
 * docs/QUOTATION_PLAN.md §4.7) read, as plain data: the pages keep their
 * guard, their 404 and the switch. Everything is read in the viewer's branches
 * through W1-A's service; the form's prices are only what it shows, since the
 * server prices every line again on save.
 */

type Search = Record<string, string | string[] | undefined>;

/** Sales → Quotations: one page of the list and the branch filter's options. */
export async function quotationListPageData(user: AuthUser, search: Search) {
  const viewer = quotationViewerOf(user);
  const query = parsePageQuery(search, QuotationListQuerySchema);
  const [list, branches] = await Promise.all([listQuotations(query, viewer), branchOptions(viewer.scope)]);
  return { list, branches, now: new Date().toISOString() };
}

export interface QuotationFormData {
  branches: BranchOption[];
  currency: string;
  /** The business's today (YYYY-MM-DD): the first day a quotation may end. */
  today: string;
  /** A new quotation's last day: Settings → Quotations' days from today. */
  defaultValidUntil: string;
  /** Settings → Quotations' terms, which a new quotation starts with. */
  defaultTerms: string;
  salespersonMode: "off" | "optional" | "required";
  can: { overridePrice: boolean; discount: boolean };
  /** The customer it is for: the edited quotation's, or the one a new quotation was started for (`?customer=`); null for a walk-in. */
  customer: CustomerSaleView | null;
  /** An edit: the quotation as saved, its customer as they stand now and its lines back on the form. */
  editing: {
    quotation: QuotationView;
    lines: QuotationFormLine[];
    /** Lines whose product the branch no longer sells: left off the form. */
    missing: number;
  } | null;
}

/** Sales → Quotations → New (for a customer, `customerId`), or an edit of one (`id`): null when the edit may not be made. */
export async function quotationFormPageData(user: AuthUser, target: { id?: string; customerId?: string } = {}): Promise<QuotationFormData | null> {
  const { id } = target;
  const viewer = quotationViewerOf(user);
  const [settings, branches, { today }] = await Promise.all([getSettingsLean(), branchOptions(viewer.scope), quotationListContext()]);
  const quotationSettings = normalizeQuotationSettings(settings.quotations);
  const currency = settings.general?.defaultCurrency || "USD";
  const owner = user.isOwner === true;
  const base = {
    branches,
    currency,
    today,
    defaultValidUntil: defaultValidUntil(today, quotationSettings.validityDays),
    defaultTerms: quotationSettings.terms,
    salespersonMode: normalizePosSettings(settings.pos).salespersonMode,
    can: { overridePrice: owner || hasPermission(user.permissions, "pos.price_override"), discount: owner || hasPermission(user.permissions, "pos.discount") },
  };
  if (!id) {
    const customer = target.customerId && isValidId(target.customerId) ? await findCustomerForSale(target.customerId) : null;
    return { ...base, customer: customer?.isActive ? customer : null, editing: null };
  }

  const quotation = await getQuotation(id, viewer).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!quotation?.can.edit) return null;
  const [customer, catalogue] = await Promise.all([
    quotation.customerId ? findCustomerForSale(quotation.customerId) : Promise.resolve(null),
    listPOSProducts({ locationId: quotation.locationId, ids: [...new Set(quotation.lines.map((line) => line.productId))] }),
  ]);
  const { lines, missing } = quotationFormLines(
    quotation.lines,
    catalogue.products,
    quotation.lines.map((line) => quotedShelfPrice(line, quotation.pricesIncludeTax, quotation.currency)),
    customerPricingOf(customer),
    currency,
  );
  return {
    ...base,
    customer,
    editing: {
      quotation,
      lines,
      missing,
    },
  };
}

export interface QuotationDetailData {
  quotation: QuotationView;
  kit: QuotationPrintKit;
  emailConfigured: boolean;
  /** The quoted lines beside what the sale took of them; null before it is sold. */
  sold: QuotedVsSoldRow[] | null;
  can: { email: boolean; openInPos: boolean };
  /** Posmic D-856: the catering event the quotation was made for (changed from the event, billed by its close), or null. */
  cateringEvent: { id: string; number: string; status: string } | null;
}

/** The lines of the sale a quotation became, for "quoted vs sold". */
async function soldRows(quotation: QuotationView): Promise<QuotedVsSoldRow[] | null> {
  if (!quotation.convertedSale) return null;
  const saleId = quotation.convertedSale.id;
  const [lines, combos] = await Promise.all([
    db
      .select({
        productId: saleLines.productId,
        variantId: saleLines.variantId,
        name: saleLines.name,
        qty: saleLines.qty,
        unitSymbol: saleLines.unitSymbol,
        unitDecimals: saleLines.unitDecimals,
        comboId: saleLines.comboId,
      })
      .from(saleLines)
      .where(eq(saleLines.saleId, saleId))
      .orderBy(asc(saleLines.position)),
    db.select({ productId: saleCombos.productId, name: saleCombos.name, qty: saleCombos.qty }).from(saleCombos).where(eq(saleCombos.saleId, saleId)).orderBy(asc(saleCombos.position)),
  ]);
  return quotedVsSold(
    quotation.lines,
    lines.map(({ comboId, ...line }) => ({ ...line, inCombo: comboId !== null })),
    combos,
  );
}

/** One quotation: what the page shows, its print kit, and what this viewer may do beyond the quotation's own `can`. */
export async function quotationDetailPageData(user: AuthUser, id: string): Promise<QuotationDetailData | null> {
  const quotation = await getQuotation(id, quotationViewerOf(user)).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!quotation) return null;
  const owner = user.isOwner === true;
  const [kit, settings, sold, cateringEvent] = await Promise.all([quotationPrintKit(quotation), getSettingsLean(), soldRows(quotation), eventBadgeOfQuotation(quotation._id)]);
  return {
    quotation,
    kit,
    emailConfigured: isEmailDeliveryConfigured(settings),
    sold,
    can: {
      email: owner || hasPermission(user.permissions, "quotations.create"),
      // Posmic D-856: a catering event's quotation is billed by the event's close, never sold from the till.
      openInPos: !cateringEvent && quotation.can.convert && (owner || hasPermission(user.permissions, "pos.access")),
    },
    cateringEvent,
  };
}

/** The quotation as W1-B's print buttons take it: the record, without the view's extras. */
export function quotationRecordOf(view: QuotationView): QuotationRecord {
  const { listStatus: _listStatus, expired: _expired, today: _today, location: _location, salesperson: _salesperson, createdByName: _createdByName, convertedSale: _convertedSale, can: _can, lines, ...record } = view;
  return { ...record, requestKey: null, lines: lines.map(({ onHand: _onHand, ...line }) => line) };
}

/**
 * The quotation a sale was made from, for "From QT-…" on the sale's page:
 * its number, and whether this viewer can open it (quotations on and
 * `quotations.view`). Null for a sale made without one.
 */
export async function saleQuotationLink(user: AuthUser, saleId: string): Promise<{ id: string; number: string; canOpen: boolean } | null> {
  if (!isValidId(saleId)) return null;
  const [row] = await db
    .select({ id: quotations._id, number: quotations.number })
    .from(sales)
    .innerJoin(quotations, eq(quotations._id, sales.quotationId))
    .where(eq(sales._id, saleId.toLowerCase()))
    .limit(1);
  if (!row) return null;
  const canOpen = (user.isOwner === true || hasPermission(user.permissions, "quotations.view")) && (await quotationsOn());
  return { id: row.id, number: row.number, canOpen };
}

