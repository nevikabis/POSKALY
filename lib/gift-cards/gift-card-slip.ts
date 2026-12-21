import { renderBarcode } from "@/lib/invoice-templates/barcode";

/**
 * A gift card's printed slip (R12, G13): the card's number, balance and
 * expiry, its code in print and as a Code 128 barcode a till scans
 * (lib/invoice-templates/barcode.ts). Whoever holds the slip can spend the
 * card, so the page prints it only after POST /api/gift-cards/:id/slip
 * (`gift_cards.reveal` and a reason), and keeps neither the code nor the
 * HTML once the print dialog has it. Never the PIN.
 *
 * The words are the page's language: the caller passes them (`labels`), so
 * the HTML here holds no English of its own. Client-safe.
 */

export interface GiftCardSlipData {
  number: string;
  /** The code as printed (`formatGiftCardCode`). */
  code: string;
  /** The code as stored, which the barcode encodes and a till's lookup reads. */
  barcode: string;
  balance: number;
  expiresAt: string | null;
  hasPin: boolean;
}

export interface GiftCardSlipLabels {
  title: string;
  number: string;
  balance: string;
  expires: string;
  never: string;
  code: string;
  /** Printed under the code when the card has a PIN (the PIN itself never is). */
  pinNote: string;
  keepSafe: string;
}

/** Wide enough for a 24-character code at a scannable module width, narrow enough for a till's roll. */
const BARCODE_BOX = { widthMm: 64, heightMm: 14 } as const;

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** The barcode's SVG, or null when the code cannot be drawn (the slip then prints the code alone). */
export function giftCardSlipBarcode(value: string): string | null {
  const result = renderBarcode({ source: "fixed", value, format: "code128", showText: false, textSizePx: 10 }, value, BARCODE_BOX);
  return result.ok ? result.svg : null;
}

export function renderGiftCardSlipHtml(
  slip: GiftCardSlipData,
  options: { labels: GiftCardSlipLabels; fp: (amount: number) => string; day: (iso: string) => string; storeName?: string | null },
): string {
  const { labels } = options;
  const barcode = giftCardSlipBarcode(slip.barcode);
  const row = (label: string, value: string) => `<div class="row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
  return `<!doctype html><html><head><meta charset="utf-8" /><title>${escapeHtml(`${labels.title} ${slip.number}`)}</title><style>
@page { size: 80mm auto; margin: 4mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #000; background: #fff; font-size: 12px; }
.slip { width: 72mm; margin: 0 auto; }
h1 { font-size: 15px; text-align: center; margin: 0 0 1mm; }
.store { text-align: center; margin: 0 0 3mm; }
.row { display: flex; justify-content: space-between; gap: 4mm; margin: 1mm 0; }
.balance strong { font-size: 16px; }
.barcode { height: ${BARCODE_BOX.heightMm}mm; margin: 4mm 0 1mm; }
.code { text-align: center; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 14px; letter-spacing: 1px; word-break: break-all; }
.note { text-align: center; font-size: 10px; margin-top: 3mm; }
</style></head><body><div class="slip">
<h1>${escapeHtml(labels.title)}</h1>${options.storeName ? `<p class="store">${escapeHtml(options.storeName)}</p>` : ""}
${row(labels.number, slip.number)}<div class="balance">${row(labels.balance, options.fp(slip.balance))}</div>${row(labels.expires, slip.expiresAt ? options.day(slip.expiresAt) : labels.never)}
${barcode ? `<div class="barcode">${barcode}</div>` : ""}<p class="code" aria-label="${escapeHtml(labels.code)}">${escapeHtml(slip.code)}</p>
${slip.hasPin ? `<p class="note">${escapeHtml(labels.pinNote)}</p>` : ""}<p class="note">${escapeHtml(labels.keepSafe)}</p>
</div></body></html>`;
}
