"use client";

import QRCode from "qrcode";
import { renderBarcodeSvg } from "@/lib/barcode/render";
import { appendPrintFrame, printFrameDocument } from "@/lib/printing/print-frame";
import { printHtmlWithQz } from "@/lib/printing/qz-client";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import { RECEIPT_SUB_LINE, type ReceiptPrintPayload } from "@/lib/pos/pos-types";
import type { ReceiptTemplate } from "@/lib/settings/sections/receipt";

/**
 * The till's receipt: M2's receipt template (Settings → Receipt plus the
 * branch's own identity) around the sale's payload, printed through the
 * browser (a hidden iframe, so only the print dialog shows) or straight to
 * the register's QZ Tray printer (M2's `Register.printerProfile`).
 *
 * The words on the slip are the till's own language: the caller passes
 * them (`labels`), so the HTML here holds no English of its own.
 */

export interface ReceiptLabels {
  receipt: string;
  date: string;
  cashier: string;
  /** G12: the salesperson's line ("Served by"); absent, the line is left out. */
  salesperson?: string;
  /** G11: "Batch" and "Exp" under a line kept by batch; absent, batches are not printed. */
  batch?: string;
  expires?: string;
  /** "Mfg" before a batch's made day; absent, the made day is not printed. */
  manufactured?: string;
  /** CRM 2 P37: "S/N" and "Warranty until" under a line sold by serial; absent, serials are not printed. */
  serial?: string;
  warranty?: string;
  customer: string;
  /** G1: the business's tax number when Settings → Tax names it nothing ("Tax ID"); absent, not printed. */
  taxNumber?: string;
  /** G2: the line under the customer with their tax ID; absent, not printed. */
  customerTaxId?: string;
  qty: string;
  item: string;
  price: string;
  amount: string;
  subtotal: string;
  discount: string;
  tax: string;
  taxIncluded: string;
  taxExempt: string;
  rounding: string;
  total: string;
  paid: string;
  change: string;
  due: string;
  thanks: string;
  provisional: string;
  scanHint: string;
  /** CRM 2 P42: "You saved" under a receipt's offers; absent, the line is left out. */
  saved?: string;
  /** v1.1 (W5-T2): the word before the table a restaurant sale was made on ("Table"); absent, it prints in English. */
  table?: string;
  /** rst-t4 (CG-KP): the words over a counter sale's order number ("Your order number"); absent, English. */
  orderNumber?: string;
}

/** G11/G18: a rate's name as printed: "VAT 15%", or "Bag levy" for a fixed amount per unit. */
export function receiptTaxLineLabel(line: { name: string; rate: number; fixed?: number }, formatPercent: (rate: number) => string = (rate) => `${Number(rate.toFixed(3))}%`): string {
  if (typeof line.fixed === "number") return line.name;
  return line.name ? `${line.name} ${formatPercent(line.rate)}` : formatPercent(line.rate);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export interface RenderReceiptOptions {
  template: ReceiptTemplate;
  labels: ReceiptLabels;
  fp: (amount: number) => string;
  locale: string;
  /** Optional IANA zone for a deterministic or store-local receipt time. */
  timeZone?: string;
  /** The origin of the receipt link in the QR code; absent prints no QR code. */
  lookupUrl?: string | null;
  /**
   * BT T3 Fashion (posmic D-767): a gift receipt: what was bought and the sale's number (its barcode finds the sale for an
   * exchange), without a price, a discount, the totals or the payments. The band and the note under the lines are the till's words.
   */
  gift?: { title: string; detail: string; note: string } | null;
}

/**
 * G11: "Batch L2410A · Mfg 2026-03-31 · Exp 2027-03-31" under a line kept by batch, one per batch it
 * came from ("Mfg" only when the batch's made day is known); "Exp 2027-03-31" for a batch known only by its expiry.
 */
function batchLine(batches: ReceiptPrintPayload["lines"][number]["batches"], labels: ReceiptLabels): string {
  if (!batches || batches.length === 0 || !labels.batch) return "";
  return batches
    .map((batch) => {
      const number = shownBatchNumber(batch.number, batch.expiry);
      const expires = batch.expiry && labels.expires ? `${labels.expires} ${batch.expiry}` : "";
      const made = batch.manufactured && labels.manufactured ? `${labels.manufactured} ${batch.manufactured}` : "";
      const words = [number ? `${labels.batch} ${number}` : "", made, expires].filter(Boolean).join(" · ");
      return words ? `<div class="sub">${escapeHtml(words)}</div>` : "";
    })
    .join("");
}

/** CRM 2 P37: "S/N 352099001761481 · Warranty until 2027-05-05" under a line sold by serial, one per unit. */
function serialLines(serials: ReceiptPrintPayload["lines"][number]["serials"], labels: ReceiptLabels): string {
  if (!serials || serials.length === 0 || !labels.serial) return "";
  return serials
    .map((unit) => {
      const number = unit.serial2 ? `${unit.serial} / ${unit.serial2}` : unit.serial;
      const warranty = unit.warrantyUntil && labels.warranty ? `${labels.warranty} ${unit.warrantyUntil}` : "";
      return `<div class="sub">${escapeHtml([`${labels.serial} ${number}`, warranty].filter(Boolean).join(" · "))}</div>`;
    })
    .join("");
}

/** A combo's parts under its line (docs/COMBO_PLAN.md P9): what is in the bag, without prices. */
/** A line's name, and what it carries under it ("Stylist: Rahim", pos-types `nameWithProvider`) as sub-lines. */
function lineNameHtml(name: string): string {
  const [first, ...under] = name.split(RECEIPT_SUB_LINE);
  return `${escapeHtml(first ?? "")}${under.map((text) => `<div class="sub">${escapeHtml(text)}</div>`).join("")}`;
}

function partLines(parts: ReceiptPrintPayload["lines"][number]["parts"], labels: ReceiptLabels): string {
  if (!parts || parts.length === 0) return "";
  // "Rice 10 kg" for a unit that says itself, "Oil 2 L × 2" for pieces.
  return parts.map((part) => `<div class="sub">· ${escapeHtml(part.unit && part.unit !== "pc" ? `${part.name} ${part.quantity} ${part.unit}` : `${part.name} × ${part.quantity}`)}${serialLines(part.serials, labels)}</div>`).join("");
}

export async function renderReceiptHtml(receipt: ReceiptPrintPayload, options: RenderReceiptOptions): Promise<string> {
  const { template, labels, fp } = options;
  const width = template.paperWidth === 58 ? 58 : 80;
  const dateOptions: Intl.DateTimeFormatOptions = { dateStyle: "short", timeStyle: "short" };
  if (options.timeZone) dateOptions.timeZone = options.timeZone;
  const dateText = new Intl.DateTimeFormat(options.locale || "en", dateOptions).format(new Date(receipt.soldAt));
  const barcodeSvg = renderBarcodeSvg(receipt.number.replace(/[^A-Za-z0-9-]/g, "") || "RECEIPT", {
    format: "code128",
    heightMm: 10,
    includeText: true,
    scale: 1,
    paddingMm: 1,
  });
  const qrSrc = options.lookupUrl
    ? await QRCode.toDataURL(options.lookupUrl, { width: 96, margin: 0, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } }).catch(() => "")
    : "";
  const row = (label: string, value: string, strong = false) =>
    `<div class="r${strong ? " grand" : ""}"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`;
  // The paper adds up (lib/pos/receipt-figures.ts): tax added on top is always printed, tax
  // an exempt sale was spared comes off with its amount, tax inside the prices is information.
  // G11 (Settings → Receipt "One line per tax rate", off by default): one line per rate — in place of the tax
  // added on top (they add up to it), or under the tax inside the prices, which is information.
  const rateRows = template.showTaxByRate && receipt.taxMode !== "exempt" ? (receipt.taxLines ?? []).filter((line) => line.tax !== 0) : [];
  const subRow = (label: string, value: string) => `<div class="r sub"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`;
  const taxRow =
    receipt.taxMode === "exempt"
      ? receipt.tax > 0
        ? row(receipt.taxExemptReason ? `${labels.taxExempt} · ${receipt.taxExemptReason}` : labels.taxExempt, `-${fp(receipt.tax)}`)
        : row(labels.taxExempt, receipt.taxExemptReason ? receipt.taxExemptReason : fp(0))
      : receipt.tax > 0
        ? receipt.taxMode === "added" && rateRows.length > 0
          ? rateRows.map((line) => row(receiptTaxLineLabel(line), fp(line.tax))).join("")
          : row(receipt.taxMode === "included" ? labels.taxIncluded : labels.tax, fp(receipt.tax)) +
            (receipt.taxMode === "included" && rateRows.length > 0 ? rateRows.map((line) => subRow(receiptTaxLineLabel(line), fp(line.tax))).join("") : "")
        : "";
  // G1/G2: the business's tax number under its details, the customer's under their name.
  const taxNumberLine =
    template.showTaxNumbers && template.taxNumber && labels.taxNumber
      ? `<div>${escapeHtml(`${template.taxNumberLabel || labels.taxNumber}: ${template.taxNumber}`)}</div>`
      : "";
  const items = receipt.lines
    .map(
      (line) => `<tr><td class="qty">${escapeHtml(String(line.quantity))}${line.unit && line.unit !== "pc" ? ` ${escapeHtml(line.unit)}` : ""}</td><td class="name">${lineNameHtml(line.name)}${
        line.discount ? `<div class="sub">−${fp(line.discount)}</div>` : ""
      }${batchLine(line.batches, labels)}${serialLines(line.serials, labels)}${partLines(line.parts, labels)}</td><td class="money">${fp(line.price)}</td><td class="money">${fp(line.amount)}</td></tr>`,
    )
    .join("");
  // BT T3 Fashion (posmic D-767): a gift receipt names what was bought, nothing of what it cost.
  const gift = options.gift ?? null;
  const giftItems = gift
    ? receipt.lines.map((line) => `<tr><td class="qty">${escapeHtml(String(line.quantity))}</td><td class="name">${lineNameHtml(line.name)}${partLines(line.parts, labels)}</td></tr>`).join("")
    : "";
  const meta = [template.address, template.phone, template.email].filter(Boolean).map((line) => `<div>${escapeHtml(line)}</div>`).join("") + taxNumberLine;
  const header = template.header ? `<p class="note">${escapeHtml(template.header)}</p>` : "";
  const footer = template.footer ? `<p class="note">${escapeHtml(template.footer)}</p>` : "";
  const extra = (receipt.extraLines ?? []).map((line) => row(line.label, line.value)).join("");
  // CRM 2 P42: each offer on its own line, out of the Discount it is part of, and what the customer saved.
  const offers = (receipt.offers ?? []).filter((offer) => offer.amount > 0);
  const offered = offers.reduce((sum, offer) => sum + offer.amount, 0);
  const otherDiscount = Math.round((receipt.discount - offered) * 100) / 100;
  const discountRows =
    offers.length > 0
      ? offers.map((offer) => row(offer.label, `-${fp(offer.amount)}`)).join("") + (otherDiscount > 0 ? row(labels.discount, `-${fp(otherDiscount)}`) : "")
      : receipt.discount > 0
        ? row(labels.discount, `-${fp(receipt.discount)}`)
        : "";
  const savedRow = offers.length > 0 && labels.saved && receipt.discount > 0 ? row(labels.saved, fp(receipt.discount)) : "";

  return `<!doctype html><html><head><meta charset="utf-8" /><title>${escapeHtml(labels.receipt)} ${escapeHtml(receipt.number)}</title>
<style>
html,body{background:#fff;color:#000;width:${width}mm;min-width:${width}mm;max-width:${width}mm}
body{font-family:'Courier New',ui-monospace,Menlo,monospace;margin:0 auto;padding:0}
.receipt{width:${width}mm;max-width:${width}mm;padding:4mm 2.5mm;box-sizing:border-box;font-size:${width === 58 ? 9 : 10}px;line-height:1.25}
.center{text-align:center}.store{font-size:13px;font-weight:800;margin:0;text-transform:uppercase}.meta{font-size:9px;margin-top:2px}
.logo{max-width:${width === 58 ? 30 : 40}mm;max-height:16mm;margin:0 auto 3px;display:block}
.dash{border-top:1px dashed #000;margin:5px 0}.info .line{display:flex;justify-content:space-between;gap:6px;font-size:9px}.info .val{font-weight:700}
.items{width:100%;border-collapse:collapse;font-size:9px}.items th{border-bottom:1px solid #000;padding:3px 1px;text-align:left;font-weight:800;text-transform:uppercase;font-size:8px}
.items td{padding:3px 1px;vertical-align:top}.items .qty{width:28px;text-align:center}.items .name{word-break:break-word}.items .money{text-align:right;white-space:nowrap;padding-left:4px}.sub{font-size:8px}
.totals{margin-top:4px;font-size:9px}.totals .r{display:flex;justify-content:space-between;margin:2px 0;gap:8px}.totals .grand{font-size:12px;font-weight:800;border-top:1px solid #000;border-bottom:1px solid #000;padding:4px 0;margin-top:4px}
.note{font-size:9px;text-align:center;margin:4px 0;white-space:pre-wrap}.thanks{font-size:10px;text-align:center;margin:6px 0 2px;font-weight:700}
.barcode-wrap{width:100%;max-width:${width === 58 ? 44 : 58}mm;margin:6px auto 2px}.barcode-wrap svg{display:block;width:100%;height:auto}
.qr-wrap{display:flex;flex-direction:column;align-items:center;margin-top:5px}.qr-wrap img{width:64px;height:64px}.scan-text{font-size:8px;text-align:center;margin-top:3px}
.provisional{font-size:8px;text-align:center;margin-top:2px}
.copy{border-top:1px solid #000;border-bottom:1px solid #000;margin:4px 0;padding:3px 0;text-align:center}.copy strong{display:block;font-size:14px;letter-spacing:2px}.copy span{font-size:8px}
.order{text-align:center;margin:3px 0}.order-label{font-size:9px;font-weight:800;text-transform:uppercase;letter-spacing:1px}.order-number{font-size:${width === 58 ? 26 : 32}px;font-weight:900;line-height:1.1}
@media print{@page{size:${width}mm auto;margin:0!important}html,body{margin:0!important;padding:0!important}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}.receipt{padding:3mm 2.5mm!important}}
</style></head><body><div class="receipt">
<div class="center">${template.logoUrl ? `<img class="logo" src="${escapeHtml(template.logoUrl)}" alt="" />` : ""}<p class="store">${escapeHtml(template.businessName)}</p><div class="meta">${meta}${
    template.branchName ? `<div>${escapeHtml(template.branchName)}${template.branchCode ? ` (${escapeHtml(template.branchCode)})` : ""}</div>` : ""
  }</div></div>
${header}${gift ? `<div class="copy"><strong>${escapeHtml(gift.title)}</strong><span>${escapeHtml(gift.detail)}</span></div>` : ""}<div class="dash"></div>${
    // rst-t4 (posmic CG-KP, D-473): the order number the customers' board calls, large under the header.
    receipt.orderNumber
      ? `<div class="order"><div class="order-label">${escapeHtml(labels.orderNumber ?? "Your order number")}</div><div class="order-number">${escapeHtml(receipt.orderNumber)}</div></div><div class="dash"></div>`
      : ""
  }
<div class="info"><div class="line"><span>${escapeHtml(labels.receipt)}</span><span class="val">${escapeHtml(receipt.number)}</span></div>${
    // v1.1 (W5-T2): a restaurant sale made on a table names it under the number, unless Settings → Receipt turns it off; a till snapshot from before the option prints it.
    receipt.tableName && template.showTableNumber !== false
      ? `<div class="line"><span>${escapeHtml(labels.table ?? "Table")}</span><span class="val">${escapeHtml(receipt.tableName)}</span></div>`
      : ""
  }<div class="line"><span>${escapeHtml(labels.date)}</span><span class="val">${escapeHtml(dateText)}</span></div>${
    receipt.registerName ? `<div class="line"><span></span><span>${escapeHtml(receipt.registerName)}</span></div>` : ""
  }${receipt.cashierName ? `<div class="line"><span>${escapeHtml(labels.cashier)}</span><span>${escapeHtml(receipt.cashierName)}</span></div>` : ""}${
    receipt.salespersonName && labels.salesperson
      ? `<div class="line"><span>${escapeHtml(labels.salesperson)}</span><span>${escapeHtml(receipt.salespersonName)}</span></div>`
      : ""
  }${
    receipt.customerName ? `<div class="line"><span>${escapeHtml(labels.customer)}</span><span>${escapeHtml(receipt.customerName)}</span></div>` : ""
  }${
    template.showTaxNumbers && receipt.customerTaxId && labels.customerTaxId
      ? `<div class="line"><span>${escapeHtml(labels.customerTaxId)}</span><span>${escapeHtml(receipt.customerTaxId)}</span></div>`
      : ""
  }</div><div class="dash"></div>
${gift ? `<table class="items"><thead><tr><th class="qty">${escapeHtml(labels.qty)}</th><th>${escapeHtml(labels.item)}</th></tr></thead><tbody>${giftItems}</tbody></table><p class="note">${escapeHtml(gift.note)}</p>` : `<table class="items"><thead><tr><th class="qty">${escapeHtml(labels.qty)}</th><th>${escapeHtml(labels.item)}</th><th class="money">${escapeHtml(labels.price)}</th><th class="money">${escapeHtml(labels.amount)}</th></tr></thead><tbody>${items}</tbody></table>`}
${gift ? "" : `<div class="totals">${row(labels.subtotal, fp(receipt.subtotal))}${discountRows}${template.showTaxBreakdown || receipt.taxMode !== "included" ? taxRow : ""}${
    receipt.rounding ? row(labels.rounding, fp(receipt.rounding)) : ""
  }${row(labels.total, fp(receipt.total), true)}${receipt.payments.map((payment) => row(payment.label, fp(payment.amount))).join("")}${
    receipt.change > 0 ? row(labels.change, fp(receipt.change)) : ""
  }${receipt.due && receipt.due > 0 ? row(labels.due, fp(receipt.due), true) : ""}${savedRow}${extra}</div>`}
<div class="dash"></div><div class="barcode-wrap center">${barcodeSvg}</div>${receipt.localReceiptNumber ? `<p class="provisional">${escapeHtml(labels.provisional)}</p>` : ""}
<p class="thanks">${escapeHtml(labels.thanks)}</p>${footer}
${qrSrc && !gift ? `<div class="qr-wrap"><img src="${qrSrc}" alt="" /><p class="scan-text">${escapeHtml(labels.scanHint)}</p></div>` : ""}
</div></body></html>`;
}

/**
 * Print through the browser: a hidden iframe, so the cashier only sees the
 * system print dialog. The receipt is the frame's `srcdoc`, in a sandbox no
 * script can run in (lib/printing/print-frame.ts). It prints once the page
 * has loaded, or 350 ms after it was parsed when an image is slow to come.
 * The iframe is removed once the dialog closes (or after a safety timeout).
 */
export function printHtmlInBrowser(html: string, title: string): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  const iframe = appendPrintFrame(html, { title });
  const cleanup = () => {
    if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
  };
  if (!iframe.contentWindow) {
    cleanup();
    return false;
  }
  void printFrameDocument(iframe, { settleMs: 350 }).then((doc) => {
    const handle = iframe.contentWindow;
    if (!doc || !handle) return cleanup();
    try {
      handle.focus();
      handle.print();
    } catch (error) {
      console.error("Print failed", error);
    }
    const safety = window.setTimeout(cleanup, 2000);
    const onAfterPrint = () => {
      window.clearTimeout(safety);
      handle.removeEventListener("afterprint", onAfterPrint);
      cleanup();
    };
    handle.addEventListener("afterprint", onAfterPrint);
  });
  return true;
}

/** Print to the register's QZ printer; false (never throws) when QZ Tray is not there. */
export async function printHtmlOnRegisterPrinter(html: string, printerName: string, widthMm: number): Promise<boolean> {
  try {
    await printHtmlWithQz(printerName, html, { jobName: "Receipt", widthMm });
    return true;
  } catch {
    return false;
  }
}
