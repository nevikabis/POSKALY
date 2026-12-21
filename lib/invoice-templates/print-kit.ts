import "server-only";

import { eq } from "drizzle-orm";
import { getSettingsLean } from "@/lib/catalog/business-settings";
import { withoutNulls } from "@/lib/catalog/db-helpers";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { pointsExpiryOf } from "@/lib/loyalty/points-expiry-rules";
import { db } from "@/lib/pg/client";
import { customers, locations, users, type PartyAddress } from "@/lib/pg/schema";
import type { QuotationRecord } from "@/lib/sales/quotations/quotation-types";
import { resolveReceiptTemplate } from "@/lib/settings/sections/receipt";
import type { PrintCustomer, PrintIdentity } from "./context-types";
import { resolveTemplateLocale } from "./locale";
import { buildPresetDesign, STANDARD_PRESETS } from "./presets";
import { resolveDefault } from "./service";
import type { TillReceiptTemplate } from "./till-receipt";
import { SCHEMA_VERSION, TEMPLATE_LIMITS, type InvoiceTemplate, type TemplateCategory, type TemplateLocale } from "./types";
import type { PrintWords } from "./words";
import { printWords } from "./words-server";

/**
 * What a print needs from the server besides the sale (D-P14): the category's
 * default template (null: print today's output, D-P02), its words in its own
 * language, and — for a stored sale — the identity of the sale's branch and
 * the customer's contact lines. The render context is built on the client
 * from the sale (lib/invoice-templates/context.ts).
 *
 * Reads only. Nothing here carries settings beyond the identity a receipt
 * already prints.
 */
export interface PrintKit {
  template: InvoiceTemplate | null;
  /** Null with no template. */
  words: PrintWords | null;
  identity?: PrintIdentity;
  customer?: PrintCustomer;
  /** The business's time zone, for the printed date. */
  timeZone?: string;
}

/** The default and its words: the till's kit (its identity comes from its own snapshot). */
export async function categoryPrintKit(category: TemplateCategory): Promise<PrintKit> {
  const template = await resolveDefault(category);
  if (!template) return { template: null, words: null };
  const settings = await getSettingsLean();
  return { template, words: printWords(template.locale), timeZone: settings.general?.timezone || undefined };
}

/**
 * The receipt default for the till's snapshot (§4.10): the template with its
 * words, or null with no default — and null when the template is over the
 * offline cap (64 KB), so the till prints the standard receipt rather than
 * carry it (D-18).
 */
export async function tillReceiptTemplate(): Promise<TillReceiptTemplate | null> {
  const kit = await categoryPrintKit("receipt");
  if (!kit.template || !kit.words) return null;
  if (Buffer.byteLength(JSON.stringify(kit.template), "utf8") > TEMPLATE_LIMITS.receiptOfflineBytes) return null;
  return { template: kit.template, words: kit.words, ...(kit.timeZone ? { timeZone: kit.timeZone } : {}) };
}

/**
 * A quotation's kit (docs/QUOTATION_PLAN.md §4.5): always one to print with,
 * since a quotation has no other print — the Quotation default, or without
 * one the standard quotation preset in the business's language (`isPreset`).
 * The identity is the quotation's branch's; who it is for is read from the
 * quotation itself (`quotationPrintCustomer`), so no customer is looked up.
 * Besides: the salesperson's name, today's business day (for "expired") and
 * the business's time zone. Reads only.
 */
export interface QuotationPrintKit extends PrintKit {
  template: InvoiceTemplate;
  words: PrintWords;
  identity: PrintIdentity;
  /** No Quotation default: `template` is the standard preset, made now. */
  isPreset: boolean;
  salespersonName: string | null;
  /** YYYY-MM-DD in the business's time zone. */
  today: string;
}

export async function quotationPrintKit(
  quotation: Pick<QuotationRecord, "locationId" | "salespersonId">,
  options: { locale?: TemplateLocale; now?: Date } = {},
): Promise<QuotationPrintKit> {
  const [settings, saved, salesperson] = await Promise.all([
    getSettingsLean(),
    resolveDefault("quotation"),
    quotation.salespersonId && isValidId(quotation.salespersonId)
      ? db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, quotation.salespersonId.toLowerCase()))
          .limit(1)
          .then(([row]) => row?.name?.trim() || null)
      : Promise.resolve(null),
  ]);
  const locale = options.locale ?? saved?.locale ?? resolveTemplateLocale(settings.general?.defaultLanguage);
  const kit = await salePrintKit({ locationId: quotation.locationId }, "quotation", { locale });
  const words = kit.words ?? printWords(locale);
  const template: InvoiceTemplate = saved ?? {
    ...buildPresetDesign(STANDARD_PRESETS.quotation, words),
    id: `preset:${STANDARD_PRESETS.quotation}`,
    category: "quotation",
    name: STANDARD_PRESETS.quotation,
    isDefault: false,
    presetKey: STANDARD_PRESETS.quotation,
    version: 1,
    schemaVersion: SCHEMA_VERSION,
  };
  return {
    ...kit,
    template,
    words,
    identity: kit.identity!,
    customer: {},
    isPreset: !saved,
    salespersonName: salesperson,
    today: businessDay(options.now ?? new Date(), resolveTimeZone(settings.general?.timezone)),
  };
}

/** An address as the lines an envelope reads; the country by its name in the template's language. */
export function partyAddressLines(address: PartyAddress | null | undefined, locale: TemplateLocale): string[] {
  if (!address) return [];
  const own = (value: string | undefined) => (value ?? "").trim();
  const place = [own(address.city), [own(address.state), own(address.postalCode)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  let country = own(address.country);
  if (country) {
    try {
      country = new Intl.DisplayNames([locale], { type: "region" }).of(country) ?? country;
    } catch {
      // An unknown code prints as stored.
    }
  }
  return [own(address.street), own(address.apartment), place, country].filter(Boolean);
}

/** CRM 2 P33: when the customer's points expire, for the optional `customer.pointsExpiry` field. */
function withPointsExpiry(customer: { loyaltyPoints?: number; loyaltyLastActivityAt?: Date }, loyalty: unknown): Pick<PrintCustomer, "pointsExpireAt"> {
  const at = pointsExpiryOf({ balances: { loyaltyPoints: Number(customer.loyaltyPoints ?? 0) }, loyaltyLastActivityAt: customer.loyaltyLastActivityAt }, loyalty);
  return at ? { pointsExpireAt: at } : {};
}

/**
 * A stored sale's kit: the default, the sale's branch identity and the
 * customer's contact lines. The words are in `locale` when one is asked for
 * (the editor's preview of a design in that language), else in the default's.
 * Without a default and without `locale`, there is nothing to print with a
 * template: `{ template: null }` (the caller prints the standard way).
 */
export async function salePrintKit(
  /** The sale's branch and customer (ids, or what holds them as text). */
  sale: { locationId: unknown; customerId?: unknown },
  category: TemplateCategory,
  options: { locale?: TemplateLocale } = {},
): Promise<PrintKit> {
  const template = await resolveDefault(category);
  if (!template && !options.locale) return { template: null, words: null };
  const locale = options.locale ?? template!.locale;
  const locationId = String(sale.locationId ?? "").toLowerCase();
  const customerId = sale.customerId ? String(sale.customerId).toLowerCase() : "";
  const [settings, branch, customer] = await Promise.all([
    getSettingsLean(),
    isValidId(locationId)
      ? db
          .select({
            name: locations.name,
            code: locations.code,
            address: locations.address,
            phone: locations.phone,
            email: locations.email,
            receiptHeader: locations.receiptHeader,
            receiptFooter: locations.receiptFooter,
            taxRegistrationNumber: locations.taxRegistrationNumber,
          })
          .from(locations)
          .where(eq(locations._id, locationId))
          .limit(1)
          .then(([row]) => (row ? withoutNulls(row) : null))
      : Promise.resolve(null),
    isValidId(customerId)
      ? db
          .select({
            phone: customers.phone,
            email: customers.email,
            address: customers.address,
            taxId: customers.taxId,
            loyaltyPoints: customers.balanceLoyaltyPoints,
            loyaltyLastActivityAt: customers.loyaltyLastActivityAt,
          })
          .from(customers)
          .where(eq(customers._id, customerId))
          .limit(1)
          .then(([row]) => (row ? withoutNulls(row) : null))
      : Promise.resolve(null),
  ]);
  const receipt = resolveReceiptTemplate(settings, branch);
  return {
    template,
    words: printWords(locale),
    identity: {
      logoUrl: receipt.logoUrl,
      businessName: receipt.businessName,
      address: receipt.address,
      phone: receipt.phone,
      email: receipt.email,
      branchName: receipt.branchName,
      branchCode: receipt.branchCode,
      header: receipt.header,
      footer: receipt.footer,
      taxNumber: receipt.taxNumber,
      taxNumberLabel: receipt.taxNumberLabel,
    },
    customer: customer
      ? {
          ...(customer.phone ? { phone: customer.phone } : {}),
          ...(customer.email ? { email: customer.email } : {}),
          ...(customer.taxId ? { taxId: customer.taxId } : {}),
          ...withPointsExpiry(customer, settings.loyalty),
          addressLines: partyAddressLines(customer.address, locale),
        }
      : {},
    timeZone: settings.general?.timezone || undefined,
  };
}
