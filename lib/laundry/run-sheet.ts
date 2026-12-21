import { printHtmlInBrowser } from "@/lib/pos/receipt-print";
import type { RunList } from "./laundry-api";

/**
 * BT Wave 3 Lane L3 (D-787): a rider's run sheet, printed in the run list's order (the day's saved order, then by window): one
 * row per run with its time window, customer, address, phone, job, what to do and, for a cash-on-delivery run, a line for the
 * cash. Plain HTML for the browser's print window; every value escaped.
 */

export interface RunSheetWords {
  title: string;
  printedAt: string;
  columns: { order: string; window: string; customer: string; address: string; phone: string; job: string; what: string; cash: string; done: string };
  kinds: { pickup: string; delivery: string };
  wholeJob: string;
  cod: string;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function runSheetHtml(runs: RunList, words: RunSheetWords): string {
  const rows = runs.errands
    .filter((errand) => errand.status !== "cancelled")
    .map((errand, index) => {
      const what = `${words.kinds[errand.kind]}${errand.kind === "delivery" ? ` · ${errand.garmentNumbers.length > 0 ? errand.garmentNumbers.join(", ") : words.wholeJob}` : ""}`;
      const cash = errand.cashOnDelivery ? words.cod : "";
      return `<tr><td>${index + 1}</td><td>${escapeHtml(`${time(errand.windowStart)}–${time(errand.windowEnd)}`)}</td><td>${escapeHtml(errand.customerName)}</td><td>${escapeHtml(errand.address)}</td><td>${escapeHtml(errand.phone ?? "")}</td><td>${escapeHtml(`${errand.number} · ${errand.jobNumber}`)}</td><td>${escapeHtml(what)}</td><td>${escapeHtml(cash)}</td><td></td></tr>`;
    })
    .join("");
  const c = words.columns;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(words.title)}</title><style>body{font:12px sans-serif;margin:16px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #999;padding:4px;text-align:left;vertical-align:top}h1{font-size:16px}</style></head><body><h1>${escapeHtml(words.title)}</h1><p>${escapeHtml(words.printedAt)}</p><table><thead><tr><th>${escapeHtml(c.order)}</th><th>${escapeHtml(c.window)}</th><th>${escapeHtml(c.customer)}</th><th>${escapeHtml(c.address)}</th><th>${escapeHtml(c.phone)}</th><th>${escapeHtml(c.job)}</th><th>${escapeHtml(c.what)}</th><th>${escapeHtml(c.cash)}</th><th>${escapeHtml(c.done)}</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
}

/** Prints the sheet from a hidden frame (the browser's print dialog), as the receipt does: no page written into a blank one. */
export function printRunSheet(runs: RunList, words: RunSheetWords): void {
  printHtmlInBrowser(runSheetHtml(runs, words), words.title);
}
