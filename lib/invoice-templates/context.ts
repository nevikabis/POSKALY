/**
 * The one context builder (D-P14): a sale's print source and the print kit's
 * identity and words → the whitelisted render context. The till, the sale
 * invoice, the preview and the editor's sample all come through here, so
 * they cannot drift apart.
 *
 * Money is never worked out here: the source carries the till's receipt
 * figures (lib/pos/receipt-figures.ts), which already add up. This only
 * copies them, makes every missing value `null` or 0, and groups the lines'
 * recorded tax by rate.
 *
 * Client-safe. Reads only.
 */
import { dayStart, isDay, isValidTimeZone } from "@/lib/dates/business-time";
import { roundMoney } from "@/lib/intl/money";
import type {
  ContextItem,
  ContextQuote,
  ContextTaxRate,
  PrintContext,
  PrintCustomer,
  PrintIdentity,
  PrintQuote,
  PrintSource,
  QuoteWatermark,
} from "./context-types";
import type { TemplateCategory } from "./types";
import { tenderWord, type PrintWords } from "./words";

export interface BuildPrintContextInput {
  category: TemplateCategory;
  source: PrintSource;
  identity: PrintIdentity;
  words: PrintWords;
  /** The sale's currency. */
  currency: string;
  /** The business's time zone (Settings → General). */
  timeZone?: string | null;
  customer?: PrintCustomer | null;
  isSample?: boolean;
}

const text = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

function iso(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function items(source: PrintSource): ContextItem[] {
  return source.lines.flatMap((line): ContextItem[] => {
    const quantity = num(line.quantity);
    const unitPrice = num(line.price);
    const amount = Number.isFinite(line.amount) ? line.amount : roundMoney(unitPrice * quantity);
    const lineDiscount = num(line.discount);
    // The till prints a unit only when it is not a plain count (receipt-print.ts).
    const unit = text(line.unit);
    const item: ContextItem = {
      ...(line.parts ? { row: "comboHeader" as const } : {}),
      name: text(line.name) ?? "",
      variant: text(line.variant),
      sku: text(line.sku),
      barcode: text(line.barcode),
      qty: quantity,
      unit: unit && unit !== "pc" ? unit : null,
      unitPrice,
      amount,
      lineDiscount,
      lineTotal: roundMoney(amount - lineDiscount),
      taxRate: typeof line.taxRate === "number" && Number.isFinite(line.taxRate) ? line.taxRate : null,
      image: text(line.image),
      note: text(line.note),
      // CRM 2 P37: the units sold by serial, and their warranty's last day.
      serials: line.serials?.length ? line.serials.map((unit) => (unit.serial2 ? `${unit.serial} / ${unit.serial2}` : unit.serial)).join(", ") : null,
      warrantyUntil: (line.serials ?? []).reduce<string | null>((latest, unit) => (unit.warrantyUntil && (!latest || unit.warrantyUntil > latest) ? unit.warrantyUntil : latest), null),
    };
    // A combo's parts under it (P9): what is in the bag, without prices.
    const parts = (line.parts ?? []).map((part): ContextItem => {
      const partUnit = text(part.unit);
      return {
        row: "comboPart",
        name: text(part.name) ?? "",
        variant: null,
        sku: null,
        barcode: null,
        qty: num(part.quantity),
        unit: partUnit && partUnit !== "pc" ? partUnit : null,
        unitPrice: 0,
        amount: 0,
        lineDiscount: 0,
        lineTotal: 0,
        taxRate: null,
        image: null,
        note: null,
        serials: null,
        warrantyUntil: null,
      };
    });
    return [item, ...parts];
  });
}

/**
 * G18: the tax rate by rate as the sale charged it — each rate's name, its
 * base, its tax — when the source carries its rates (`taxLines`); a row
 * that asks for names or bases prints these. None for an exempt sale.
 */
function taxBreakdownByRate(source: PrintSource): ContextTaxRate[] {
  if (source.taxMode === "exempt" || !source.taxLines) return [];
  return source.taxLines
    .filter((line) => Number.isFinite(line.tax))
    .map((line) => ({
      ...(line.name ? { name: line.name } : {}),
      rate: line.rate,
      ...(typeof line.fixed === "number" ? { fixed: line.fixed } : {}),
      taxable: roundMoney(line.taxable),
      amount: roundMoney(line.tax),
    }))
    .sort((a, b) => a.rate - b.rate || (a.name ?? "").localeCompare(b.name ?? ""));
}

/**
 * A business day (YYYY-MM-DD) as an instant the date formats print as that
 * day: noon there in the business's time zone, or noon UTC without one.
 */
function dayAsIso(day: string, timeZone: string | null): string | null {
  if (!isDay(day)) return null;
  const start = timeZone && isValidTimeZone(timeZone) ? dayStart(day, timeZone).getTime() : Date.parse(`${day}T00:00:00Z`);
  return new Date(start + 12 * 60 * 60 * 1000).toISOString();
}

const WATERMARKED: readonly QuoteWatermark[] = ["expired", "declined", "cancelled"];

/** A quotation's facts (docs/QUOTATION_PLAN.md §4.5): its days as printable instants, its corner mark. */
function quoteContext(quote: PrintQuote, timeZone: string | null): ContextQuote {
  return {
    number: text(quote.number) ?? "",
    revision: Math.max(1, Math.trunc(num(quote.revision)) || 1),
    issuedOn: dayAsIso(quote.issuedOn, timeZone),
    validUntil: dayAsIso(quote.validUntil, timeZone),
    status: quote.status,
    terms: text(quote.terms),
    salesperson: text(quote.salesperson),
    proForma: Boolean(quote.proForma),
    watermark: (WATERMARKED as readonly string[]).includes(quote.status) ? (quote.status as QuoteWatermark) : null,
  };
}

/** The lines' recorded tax by rate, lowest rate first; none for an exempt sale. */
function taxBreakdown(source: PrintSource): ContextTaxRate[] {
  if (source.taxMode === "exempt") return [];
  const byRate = new Map<number, number>();
  for (const entry of source.lines.flatMap((line) => [line, ...(line.partTaxes ?? [])])) {
    if (typeof entry.taxRate !== "number" || !(entry.taxRate > 0) || typeof entry.taxAmount !== "number") continue;
    byRate.set(entry.taxRate, (byRate.get(entry.taxRate) ?? 0) + entry.taxAmount);
  }
  return [...byRate.entries()].sort(([a], [b]) => a - b).map(([rate, amount]) => ({ rate, amount: roundMoney(amount) }));
}

/**
 * CRM 2 P42: each automatic offer on a line of its own (what it took off, already in the
 * Discount), then what the customer saved, as the till's receipt prints them. None without offers.
 */
function offerExtras(source: PrintSource, words: PrintWords): PrintContext["extras"] {
  const offers = (source.offers ?? []).filter((offer) => num(offer.amount) > 0);
  if (offers.length === 0) return [];
  return [
    ...offers.map((offer) => ({ label: text(offer.label) ?? "", value: "", amount: -roundMoney(offer.amount) })),
    { label: words.text.youSaved, value: "", amount: roundMoney(num(source.discount)) },
  ];
}

export function buildPrintContext(input: BuildPrintContextInput): PrintContext {
  const { source, identity, words } = input;
  const payments = source.payments.map((payment) => ({
    label: payment.method ? tenderWord(words, payment.method) : payment.label,
    amount: num(payment.amount),
  }));
  const paid = roundMoney(payments.reduce((sum, payment) => sum + payment.amount, 0));
  const due = num(source.due);
  const methods = [...new Set(payments.map((payment) => payment.label).filter(Boolean))];
  const paymentStatus = source.paymentStatus ?? (due > 0 ? (paid > 0 ? "partially_paid" : "unpaid") : "paid");
  const timeZone = text(input.timeZone);
  const quote = source.quote ? quoteContext(source.quote, timeZone) : null;
  return {
    category: input.category,
    locale: words.locale,
    isSample: Boolean(input.isSample),
    words,
    timeZone,
    store: {
      name: text(identity.businessName),
      phone: text(identity.phone),
      email: text(identity.email),
      address: text(identity.address),
      logo: text(identity.logoUrl),
      taxNumber: text(identity.taxNumber),
      taxNumberLabel: text(identity.taxNumberLabel),
    },
    branch: {
      name: text(identity.branchName) ?? text(source.branchName),
      code: text(identity.branchCode),
      header: text(identity.header),
      footer: text(identity.footer),
    },
    sale: {
      number: text(source.number) ?? "",
      // A quotation's "sale" is the offer: its date is the day it was issued.
      date: quote ? quote.issuedOn : iso(source.soldAt),
      paymentStatus,
      paymentMethod: methods.length > 0 ? methods.join(" + ") : null,
      cashier: text(source.cashierName),
      register: text(source.registerName),
      channel: source.channel ?? null,
      note: text(source.note),
      provisional: Boolean(text(source.localReceiptNumber)),
      taxExemptReason: text(source.taxExemptReason),
      table: text(source.tableName),
    },
    customer: {
      name: text(source.customerName),
      phone: text(input.customer?.phone),
      email: text(input.customer?.email),
      addressLines: (input.customer?.addressLines ?? []).map((line) => line.trim()).filter(Boolean),
      taxId: text(source.customerTaxId) ?? text(input.customer?.taxId),
      pointsExpiry: iso(input.customer?.pointsExpireAt),
    },
    items: items(source),
    money: {
      currency: input.currency,
      subtotal: num(source.subtotal),
      discount: num(source.discount),
      tax: num(source.tax),
      taxMode: source.taxMode,
      taxBreakdown: taxBreakdown(source),
      taxBreakdownByRate: taxBreakdownByRate(source),
      rounding: num(source.rounding),
      total: num(source.total),
      paid,
      change: num(source.change),
      due,
      returned: num(source.returnedTotal),
    },
    payments,
    extras: [...offerExtras(source, words), ...(source.extraLines ?? []).filter((line) => text(line.label) || text(line.value))],
    page: { number: 1, count: 1 },
    ...(quote ? { quote } : {}),
  };
}
