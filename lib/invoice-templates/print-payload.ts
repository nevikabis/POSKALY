/**
 * A stored sale as a template prints it (D-P14): the till's reprint payload
 * (`receiptFor` in components/pos/pos-terminal.tsx), built the same way —
 * shelf prices and every markdown once through `storedSaleReceiptFigures`,
 * so the paper adds up — plus what a template can show besides: each line's
 * SKU, variant, barcode, image, note and tax, the payment status, the note
 * and what was returned.
 *
 * A stored quotation prints the same way (`quotationPrintPayload`,
 * docs/QUOTATION_PLAN.md §4.5): its snapshot read as a sale would be, so its
 * paper adds up as the sale made from it will, with its own facts besides.
 *
 * Client-safe: the sale detail page builds it from the `SaleDetail` it
 * already holds; the till's own payloads are valid sources as they are.
 */
import { receiptLineSources, storedSaleReceiptFigures } from "@/lib/pos/receipt-figures";
import { receiptLineInPack } from "@/lib/pack-units/pack-receipt";
import type { ReceiptPrintPayload } from "@/lib/pos/pos-types";
import { receiptTableOf } from "@/lib/pos/sale-table";
import { quotationListStatus } from "@/lib/sales/quotations/quotation-rules";
import type { QuotationRecord } from "@/lib/sales/quotations/quotation-types";
import type { SaleDetail } from "@/lib/sales/sale-read";
import type { PrintCustomer, PrintSource } from "./context-types";

export interface SalePrintOptions {
  /** A tender kind's name in the viewer's language (the till's `tenderLabel`). */
  tenderLabel: (method: string) => string;
  /** Lines modules add under the totals (components/pos/receipt-slots.tsx); none when absent. */
  extraLines?: ReceiptPrintPayload["extraLines"];
}

const text = (value: string | null | undefined) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

export function salePrintPayload(sale: SaleDetail, options: SalePrintOptions): PrintSource {
  // Posmic CG-37 (D-490): a line sold in a pack prints its packs.
  const figures = storedSaleReceiptFigures({ ...sale, lines: sale.lines.map((line) => receiptLineInPack(line)) });
  const sources = receiptLineSources(sale.lines);
  const change = sale.tenders.reduce((sum, tender) => sum + (tender.change ?? 0), 0);
  return {
    number: sale.number,
    soldAt: sale.soldAt,
    branchName: sale.locationName,
    registerName: sale.registerName,
    cashierName: sale.cashierName,
    customerName: sale.customerName || undefined,
    ...(sale.customerTaxId ? { customerTaxId: sale.customerTaxId } : {}),
    ...figures,
    // `storedSaleReceiptFigures` keeps the sale's lines in order, a combo's parts as one line (`receiptLineSources`).
    lines: figures.lines.map((line, index) => {
      const source = sources[index] ?? [];
      const stored = sale.lines[source[0] ?? -1];
      if (!stored) return line;
      if (stored.comboId) {
        // A combo: its own SKU and barcode; its parts' tax, each at its rate, for the tax rows.
        const combo = sale.combos?.find((entry) => entry.id === stored.comboId);
        const sku = text(combo?.sku);
        const barcode = text(combo?.barcode);
        const partTaxes = source.flatMap((at) => {
          const part = sale.lines[at];
          return part?.tax ? [{ taxRate: part.tax.rate, taxAmount: part.tax.tax }] : [];
        });
        return { ...line, ...(sku ? { sku } : {}), ...(barcode ? { barcode } : {}), ...(partTaxes.length > 0 ? { partTaxes } : {}) };
      }
      const variant = text(stored.variantName);
      const sku = text(stored.sku);
      const barcode = text(stored.barcode);
      const image = text(stored.image);
      const note = text(stored.note);
      return {
        ...line,
        ...(variant ? { variant } : {}),
        ...(sku ? { sku } : {}),
        ...(barcode ? { barcode } : {}),
        ...(image ? { image } : {}),
        ...(note ? { note } : {}),
        ...(stored.tax ? { taxRate: stored.tax.rate, taxAmount: stored.tax.tax } : {}),
      };
    }),
    payments: sale.tenders.map((tender) => ({ label: options.tenderLabel(tender.method), amount: tender.amount, method: tender.method })),
    change,
    due: sale.due,
    dueKind: sale.dueKind ?? null,
    extraLines: options.extraLines ?? [],
    localReceiptNumber: sale.localReceiptNumber,
    // v1.1 (W5-T2): a restaurant sale's table, for a template whose summary lists it.
    ...receiptTableOf(sale),
    channel: sale.channel,
    paymentStatus: sale.paymentStatus,
    ...(text(sale.note) ? { note: text(sale.note) } : {}),
    returnedTotal: sale.returnedTotal,
  };
}

export interface QuotationPrintOptions {
  /** Printed as a pro-forma invoice: the same paper, its title and the line under it say so. */
  proForma?: boolean;
  /** Today's business day (YYYY-MM-DD): past its last day an open quotation prints as expired, with the corner mark. */
  today: string;
  /** Who prepared it, by name (the record holds the id). */
  salespersonName?: string | null;
  branchName?: string | null;
}

/**
 * A stored quotation as a template prints it: its lines and totals as the
 * snapshot holds them (never priced again, so the paper is what the customer
 * was given), through `storedSaleReceiptFigures` as a sale's, and its number,
 * revision, days, status, terms and salesperson. It takes no money: no
 * tenders, nothing paid or owed. Its number is also the sale number a QR or
 * barcode element encodes, so the till's scanner finds it (§4.6).
 */
export function quotationPrintPayload(quotation: QuotationRecord, options: QuotationPrintOptions): PrintSource {
  const figures = storedSaleReceiptFigures({
    currency: quotation.currency,
    pricesIncludeTax: quotation.pricesIncludeTax,
    subtotal: quotation.subtotal,
    discount: quotation.discountTotal,
    tax: quotation.taxTotal,
    total: quotation.total,
    discountMeta: quotation.discount ? { type: quotation.discount.type, value: quotation.discount.value } : null,
    taxExemption: quotation.taxExemption ? { reason: quotation.taxExemption.reason } : null,
    rounding: { adjustment: quotation.rounding },
    // A quoted combo is one line at its price (§4.2): it prints as one, without its parts' rows.
    lines: quotation.lines.map((line) => ({
      name: line.name,
      qty: line.qty,
      unit: line.unitSymbol,
      decimals: line.unitDecimals,
      unitPrice: line.unitPrice,
      lineDiscount: line.lineDiscount
        ? { type: line.lineDiscount.type, value: line.lineDiscount.value, amount: line.lineDiscount.amount, extra: line.lineDiscount.extra ?? null }
        : null,
      tax: line.taxGroup ? { rate: line.taxGroup.rate } : null,
    })),
  });
  const terms = text(quotation.terms);
  const salesperson = text(options.salespersonName);
  const branchName = text(options.branchName);
  return {
    number: quotation.number,
    soldAt: `${quotation.issuedOn}T12:00:00.000Z`,
    ...(branchName ? { branchName } : {}),
    customerName: text(quotation.customerName),
    ...(text(quotation.customerTaxId) ? { customerTaxId: text(quotation.customerTaxId) } : {}),
    ...figures,
    lines: figures.lines.map((line, index) => {
      const stored = quotation.lines[index];
      if (!stored) return line;
      const sku = text(stored.sku);
      const note = text(stored.note);
      return {
        ...line,
        ...(sku ? { sku } : {}),
        ...(note ? { note } : {}),
        ...(stored.taxGroup ? { taxRate: stored.taxGroup.rate, taxAmount: stored.taxAmount } : {}),
      };
    }),
    payments: [],
    change: 0,
    due: 0,
    dueKind: null,
    extraLines: [],
    ...(text(quotation.note) ? { note: text(quotation.note) } : {}),
    quote: {
      number: quotation.number,
      revision: quotation.revision,
      issuedOn: quotation.issuedOn,
      validUntil: quotation.validUntil,
      status: quotationListStatus(quotation, options.today),
      ...(terms ? { terms } : {}),
      ...(salesperson ? { salesperson } : {}),
      proForma: Boolean(options.proForma),
    },
  };
}

/** Who a quotation is for, as it was written on it (P2: a walk-in's name and contact too), not as the customer reads today. */
export function quotationPrintCustomer(quotation: Pick<QuotationRecord, "customerPhone" | "customerEmail" | "customerTaxId" | "customerAddress">): PrintCustomer {
  const phone = text(quotation.customerPhone);
  const email = text(quotation.customerEmail);
  const taxId = text(quotation.customerTaxId);
  return {
    ...(phone ? { phone } : {}),
    ...(email ? { email } : {}),
    ...(taxId ? { taxId } : {}),
    addressLines: (quotation.customerAddress ?? "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
  };
}
