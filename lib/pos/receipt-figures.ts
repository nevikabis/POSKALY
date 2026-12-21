import { quantizeToCurrency, roundMoney } from "@/lib/intl/money";
import type { POSReceiptLine, POSReceiptPart, POSReceiptSerial, ReceiptPrintPayload, ReceiptTaxLine } from "@/lib/pos/pos-types";
import type { TaxRateTotal } from "@/lib/tax/document-tax";
import { computeLineDiscountAmount, computeSaleTotals, type SaleTotals } from "@/lib/tax/sale-totals";
import { effectiveRate, fixedPerUnit, groupFromStoredComponents, type ResolvedTaxGroup } from "@/lib/tax/tax-groups";

/**
 * The money half of every receipt the till prints, worked out one way so the
 * paper reconciles (main-app's lib/pos/receipt-payload.ts rules, which the
 * till's own builders had lost — Q1, with main-app's receipt tests ported):
 *
 *   Sub Total − Discount + Tax (when added) − Tax spared (exempt) + Rounding = TOTAL
 *
 * The lines carry the shelf prices the customer saw and each line's amount is
 * price × quantity, so they add up to the Sub Total; the Discount is every
 * markdown counted once (line discounts and the sale discount, at shelf
 * value); tax inside the prices is printed for information, not added; an
 * exempt sale at tax-inclusive prices prints the tax it was spared, which
 * comes off.
 *
 * Client-safe: the provisional receipt of an offline sale is built from the
 * cart, an online sale's and every reprint from the sale the server stored.
 */

export type ReceiptFigures = Pick<
  ReceiptPrintPayload,
  "lines" | "subtotal" | "discount" | "tax" | "taxMode" | "taxExemptReason" | "rounding" | "total" | "taxLines" | "offers"
>;

/** A stored or worked rate as the receipt prints it (G11, G18); rates that took nothing are left out. */
function receiptTaxLines(rates: ReadonlyArray<Pick<TaxRateTotal, "name" | "rate" | "taxable" | "tax"> & { fixed?: number; rateId?: string }>): ReceiptTaxLine[] {
  const byRate = new Map<string, ReceiptTaxLine>();
  for (const rate of rates) {
    const key = rate.rateId ?? `${rate.name}|${rate.rate}|${rate.fixed ?? ""}`;
    const row = byRate.get(key) ?? { name: rate.name, rate: rate.rate, ...(typeof rate.fixed === "number" ? { fixed: rate.fixed } : {}), taxable: 0, tax: 0 };
    row.taxable = roundMoney(row.taxable + (Number(rate.taxable) || 0));
    row.tax = roundMoney(row.tax + (Number(rate.tax) || 0));
    byRate.set(key, row);
  }
  return [...byRate.values()].filter((row) => row.tax !== 0);
}

export interface ReceiptLineInput {
  name: string;
  quantity: number;
  unit?: string;
  /** The shelf price: tax-inclusive when the business marks its prices so. */
  price: number;
  /** This line's own markdown at shelf value, shown under it (also in the Discount). */
  discount?: number;
  /** G11: the batches the units came from, printed under the line. */
  batches?: ReadonlyArray<{ number: string; expiry: string | null; manufactured?: string }>;
  /** CRM 2 P37: the units sold by serial, with their warranty's last day, printed under the line. */
  serials?: ReadonlyArray<POSReceiptSerial>;
  /** What the line comes to before its own markdown, when it is not price × quantity (a combo's price). */
  amount?: number;
  /**
   * A combo's own saving, already out of `amount` (docs/COMBO_PLAN.md P9): the sale's subtotal and
   * discount hold it, as the sale stores its parts, so the receipt takes it out of both.
   */
  offer?: number;
  /** A combo's parts, printed under it without prices. */
  parts?: ReadonlyArray<POSReceiptPart>;
  /** A stored sale's line that is part of a combo: folded into the combo's one line. */
  combo?: { id: string; name: string; qty: number };
  /** CRM 2 P42: the automatic offer that took `discount` off this line (its id and the receipt's name for it). */
  promotion?: { id: string; label: string };
}

/**
 * CRM 2 P42: the offers on the lines, one each, in the order they first come,
 * with what each took off at shelf value (already in the Discount). Absent
 * with none, so a receipt without offers is exactly as before.
 */
function receiptOffers(lines: ReadonlyArray<Pick<ReceiptLineInput, "discount" | "promotion">>): Pick<ReceiptFigures, "offers"> {
  const offers: Array<{ id: string; label: string; amount: number }> = [];
  for (const line of lines) {
    if (!line.promotion || !line.discount) continue;
    const offer = offers.find((entry) => entry.id === line.promotion!.id);
    if (offer) offer.amount = roundMoney(offer.amount + line.discount);
    else offers.push({ id: line.promotion.id, label: line.promotion.label, amount: roundMoney(line.discount) });
  }
  return offers.length > 0 ? { offers: offers.map(({ label, amount }) => ({ label, amount })) } : {};
}

/** G11: a line's batches as the receipt carries them (none for an item not kept by batch). */
function receiptBatches(batches: ReadonlyArray<{ number: string; expiry?: string | null; manufactured?: string | null }> | undefined) {
  return batches && batches.length > 0
    ? {
        batches: batches.map((batch) => ({
          number: batch.number,
          expiry: batch.expiry ?? null,
          ...(batch.manufactured ? { manufactured: batch.manufactured } : {}),
        })),
      }
    : {};
}

/** CRM 2 P37: a line's units by serial as the receipt carries them (none for an item without serial numbers). */
function receiptSerials(serials: ReadonlyArray<POSReceiptSerial> | null | undefined) {
  return serials && serials.length > 0 ? { serials: serials.map((unit) => ({ ...unit })) } : {};
}

/**
 * Which of a stored sale's lines each receipt line prints (docs/COMBO_PLAN.md P9): a line of its
 * own, or a combo's parts together, at the place of its first part. Every reader that pairs the
 * receipt's lines with the sale's (the invoice templates) goes by this.
 */
export function receiptLineSources(lines: ReadonlyArray<{ comboId?: string | null }>): number[][] {
  const out: number[][] = [];
  const at = new Map<string, number>();
  lines.forEach((line, index) => {
    if (!line.comboId) {
      out.push([index]);
      return;
    }
    const seen = at.get(line.comboId);
    if (seen === undefined) {
      at.set(line.comboId, out.length);
      out.push([index]);
    } else {
      out[seen]!.push(index);
    }
  });
  return out;
}

/** A combo's parts folded into one line: the combo at its own price, its parts under it. */
function foldComboLines(lines: ReadonlyArray<ReceiptLineInput>): ReceiptLineInput[] {
  if (!lines.some((line) => line.combo)) return [...lines];
  return receiptLineSources(lines.map((line) => ({ comboId: line.combo?.id }))).map((indices) => {
    const first = lines[indices[0]!]!;
    if (!first.combo) return first;
    const parts = indices.map((index) => lines[index]!);
    const gross = roundMoney(parts.reduce((sum, part) => sum + (part.amount ?? part.price * part.quantity), 0));
    const offer = roundMoney(parts.reduce((sum, part) => sum + (part.offer ?? 0), 0));
    const discount = roundMoney(parts.reduce((sum, part) => sum + Math.max(0, (part.discount ?? 0) - (part.offer ?? 0)), 0));
    const amount = roundMoney(gross - offer);
    const qty = Math.max(1, first.combo.qty);
    return {
      name: first.combo.name,
      quantity: first.combo.qty,
      unit: "",
      price: roundMoney(amount / qty),
      amount,
      offer,
      ...(discount > 0 ? { discount } : {}),
      parts: parts.map((part) => ({ name: part.name, quantity: part.quantity, unit: part.unit ?? "", ...receiptSerials(part.serials) })),
    };
  });
}

/** The combos' saving the lines hold: out of the receipt's subtotal and discount alike. */
const offeredOn = (lines: ReadonlyArray<ReceiptLineInput>) => roundMoney(lines.reduce((sum, line) => sum + (line.offer ?? 0), 0));

/** The figures, from the totals the sale was (or is being) charged at. */
export function receiptFiguresFromTotals(params: {
  lines: ReadonlyArray<ReceiptLineInput>;
  totals: Pick<SaleTotals, "subtotal" | "totalDiscount" | "tax" | "includedTax" | "inclusive" | "exempt"> & {
    /** The worked document: its per-rate totals become the receipt's tax lines. */
    document?: { byRate: ReadonlyArray<TaxRateTotal> };
  };
  total: number;
  rounding?: number;
  taxExemptReason?: string;
  /** The rates as stored (a reprint): used instead of the worked document's. */
  taxLines?: ReceiptTaxLine[];
}): ReceiptFigures {
  const { totals } = params;
  const taxMode: ReceiptFigures["taxMode"] = totals.exempt ? "exempt" : totals.inclusive ? "included" : "added";
  const folded = foldComboLines(params.lines);
  const offered = offeredOn(folded);
  const lines: POSReceiptLine[] = folded.map((line) => ({
    name: line.name,
    quantity: line.quantity,
    unit: line.unit ?? "",
    price: line.price,
    amount: roundMoney(line.amount ?? line.price * line.quantity),
    ...(line.discount && line.discount > 0 ? { discount: line.discount } : {}),
    ...receiptBatches(line.batches),
    ...(line.parts ? { parts: line.parts.map((part) => ({ ...part })) } : {}),
    ...receiptSerials(line.serials),
  }));
  return {
    lines,
    subtotal: roundMoney(totals.subtotal - offered),
    discount: Math.max(0, roundMoney(totals.totalDiscount - offered)),
    // Exempt: the tax inside tax-inclusive prices, which came off (none at tax-exclusive prices).
    tax: taxMode === "added" ? totals.tax : totals.includedTax,
    taxMode,
    taxExemptReason: params.taxExemptReason,
    rounding: params.rounding || undefined,
    total: params.total,
    ...withTaxLines(taxMode === "exempt" ? [] : (params.taxLines ?? receiptTaxLines(totals.document?.byRate ?? []))),
    ...receiptOffers(params.lines),
  };
}

const withTaxLines = (lines: ReceiptTaxLine[]) => (lines.length > 0 ? { taxLines: lines } : {});

/** The total a reader works out from the receipt's own lines; equal to `total` on every receipt the till prints. */
export function receiptPrintedTotal(receipt: Pick<ReceiptFigures, "subtotal" | "discount" | "tax" | "taxMode" | "rounding">): number {
  const tax = receipt.taxMode === "added" ? receipt.tax : receipt.taxMode === "exempt" ? -receipt.tax : 0;
  return roundMoney(receipt.subtotal - receipt.discount + tax + (receipt.rounding ?? 0));
}

/** What a stored sale needs to be printed (`SaleDetail`'s fields). */
export interface StoredSaleForReceipt {
  currency: string;
  pricesIncludeTax?: boolean | null;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  discountMeta?: { type?: "percent" | "amount" | null; value?: number | null } | null;
  taxExemption?: { reason?: string | null } | null;
  rounding?: { adjustment?: number | null } | null;
  lines: ReadonlyArray<{
    name: string;
    qty: number;
    unit?: string;
    decimals?: number;
    unitPrice: number;
    /** A combo's part: `amount` is its share of the saving plus `extra`, its share of a discount on top. */
    lineDiscount?: {
      type?: "percent" | "amount" | null;
      value?: number | null;
      amount?: number | null;
      source?: "combo" | "promotion" | null;
      extra?: number | null;
      /** CRM 2 P41: an automatic offer's line names it. */
      promotionId?: string | null;
      label?: string | null;
    } | null;
    /** The combo this line is a part of (`combos`). */
    comboId?: string | null;
    /** Percent, after compounding; its rates as charged (G4: a fixed rate's amount per unit). */
    tax?: {
      rate: number;
      components?: ReadonlyArray<{ rateId?: string; name: string; rate: number; compound?: boolean; fixed?: number; taxable: number; tax: number }>;
    } | null;
    /** G11: the batches the units came from. */
    batches?: ReadonlyArray<{ number: string; expiry?: string | null; manufactured?: string | null }> | null;
    /** CRM 2 P37: the units sold by serial. */
    serials?: ReadonlyArray<POSReceiptSerial> | null;
  }>;
  /** The combos sold, which their parts' lines name (docs/COMBO_PLAN.md §4.2). */
  combos?: ReadonlyArray<{ id: string; name: string; qty: number }> | null;
}

/** CRM 2 P42: the automatic offer a stored line took, for the receipt to name it. */
function promotionTagOf(line: StoredSaleForReceipt["lines"][number]): Pick<ReceiptLineInput, "promotion"> {
  const discount = line.lineDiscount;
  if (discount?.source !== "promotion") return {};
  return { promotion: { id: discount.promotionId ?? discount.label ?? "", label: discount.label || "" } };
}

/** A stored line's place in its combo, for the receipt to fold it under the combo's name. */
function comboTagOf(sale: StoredSaleForReceipt, line: StoredSaleForReceipt["lines"][number]): Pick<ReceiptLineInput, "combo"> {
  if (!line.comboId) return {};
  const combo = sale.combos?.find((entry) => entry.id === line.comboId);
  return combo ? { combo: { id: combo.id, name: combo.name, qty: combo.qty } } : {};
}

/**
 * The receipt of a sale the server stored: an online sale's first receipt and
 * every reprint. A tax-exclusive sale is stored as rung up and read back. A
 * tax-inclusive one is stored net of tax (lib/tax/sale-totals.ts
 * `storedNetSale`): its shelf prices are rebuilt from each line's recorded rate
 * (a percent) and the sale summed again, and used when that comes back to the
 * stored total; when it does not, the stored net figures print with the tax on
 * top — different from the first paper, but still adding up.
 */
export function storedSaleReceiptFigures(sale: StoredSaleForReceipt): ReceiptFigures {
  const currency = sale.currency || "USD";
  const exempt = Boolean(sale.taxExemption);
  const rounding = Number(sale.rounding?.adjustment) || 0;
  const taxExemptReason = sale.taxExemption?.reason || undefined;
  const unitOf = (line: StoredSaleForReceipt["lines"][number]) => ((line.decimals ?? 0) > 0 ? line.unit : "");
  // The rates as the sale charged them (G11, G18): what the receipt lists under the totals.
  const storedTaxLines = exempt ? [] : receiptTaxLines(sale.lines.flatMap((line) => line.tax?.components ?? []));

  if (sale.pricesIncludeTax && sale.lines.length > 0) {
    const shelf = (value: number, rate: number, fixed = 0) => quantizeToCurrency(value * (1 + rate) + fixed, currency);
    const items = sale.lines.map((line, index) => {
      // A line stored without a tax snapshot charged none: its shelf price is its price. With its rates
      // stored, the group is rebuilt from them (compound and fixed rates included, G4).
      const components = line.tax?.components ?? [];
      const percent = Number(line.tax?.rate ?? 0) / 100;
      const group: ResolvedTaxGroup | null =
        components.length > 0
          ? groupFromStoredComponents(components, `line-${index}`)
          : percent > 0
            ? { id: `line-${index}`, name: "", components: [{ rateId: `line-${index}`, name: "", rate: percent, compound: false }] }
            : null;
      const rate = effectiveRate(group);
      const fixed = fixedPerUnit(group);
      const lineDiscount = line.lineDiscount?.type
        ? {
            type: line.lineDiscount.type,
            value: line.lineDiscount.type === "amount" ? shelf(Number(line.lineDiscount.value) || 0, rate) : Number(line.lineDiscount.value) || 0,
          }
        : null;
      return { price: shelf(line.unitPrice, rate, fixed), quantity: line.qty, lineDiscount, group };
    });
    const meta = sale.discountMeta;
    const totals = computeSaleTotals({
      items,
      discount: meta?.type && Number(meta.value) > 0 ? { type: meta.type, value: Number(meta.value) } : null,
      pricesIncludeTax: true,
      exempt,
      currency,
    });
    const agrees = Math.abs(roundMoney(totals.total + rounding) - sale.total) < 0.005 && (exempt || Math.abs(totals.tax - sale.tax) < 0.005);
    if (agrees) {
      return receiptFiguresFromTotals({
        lines: sale.lines.map((line, index) => {
          const item = items[index]!;
          const discount = computeLineDiscountAmount(item.price, item.quantity, item.lineDiscount, currency);
          const tag = comboTagOf(sale, line);
          // A combo's part: its saving at shelf value is its markdown less the share of a discount on top.
          const extra = tag.combo ? Math.min(discount, shelf(Number(line.lineDiscount?.extra) || 0, effectiveRate(item.group))) : 0;
          return {
            name: line.name,
            quantity: line.qty,
            unit: unitOf(line),
            price: item.price,
            discount: discount || undefined,
            ...receiptBatches(line.batches ?? undefined),
            ...receiptSerials(line.serials),
            ...(tag.combo ? { ...tag, offer: roundMoney(discount - extra) } : {}),
            ...promotionTagOf(line),
            ...promotionTagOf(line),
          };
        }),
        totals,
        total: sale.total,
        rounding,
        taxExemptReason,
        taxLines: storedTaxLines,
      });
    }
  }

  const unfolded = sale.lines.map((line): ReceiptLineInput => {
    const discount = Number(line.lineDiscount?.amount) || 0;
    const tag = comboTagOf(sale, line);
    return {
      name: line.name,
      quantity: line.qty,
      unit: unitOf(line) ?? "",
      price: line.unitPrice,
      ...(discount ? { discount } : {}),
      ...receiptBatches(line.batches ?? undefined),
      ...receiptSerials(line.serials),
      ...(tag.combo ? { ...tag, offer: roundMoney(discount - Math.min(discount, Number(line.lineDiscount?.extra) || 0)) } : {}),
      ...promotionTagOf(line),
    };
  });
  const folded = foldComboLines(unfolded);
  const offered = offeredOn(folded);
  const lines: POSReceiptLine[] = folded.map((line) => ({
    name: line.name,
    quantity: line.quantity,
    unit: line.unit ?? "",
    price: line.price,
    amount: roundMoney(line.amount ?? line.price * line.quantity),
    ...(line.discount ? { discount: line.discount } : {}),
    ...(line.batches ? { batches: line.batches.map((batch) => ({ ...batch })) } : {}),
    ...(line.parts ? { parts: line.parts.map((part) => ({ ...part })) } : {}),
    ...receiptSerials(line.serials),
  }));
  const tax = exempt ? 0 : sale.tax;
  const subtotal = roundMoney(sale.subtotal - offered);
  let discount = Math.max(0, roundMoney(sale.discount - offered));
  // Whatever the stored discount says, the paper has to add up.
  if (receiptPrintedTotal({ subtotal, discount, tax, taxMode: "added", rounding }) !== roundMoney(sale.total)) {
    discount = Math.max(0, roundMoney(subtotal + tax + rounding - sale.total));
  }
  return {
    lines,
    subtotal,
    discount,
    tax,
    taxMode: exempt ? "exempt" : "added",
    taxExemptReason,
    rounding: rounding || undefined,
    total: sale.total,
    ...withTaxLines(storedTaxLines),
    ...receiptOffers(unfolded),
  };
}

