import { escapeHtml } from "@/lib/email/escape-html";
import { formatCurrency } from "@/lib/intl/money";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import type { NotificationTranslator } from "@/lib/notifications/notification-text";
import type { ReceiptTemplate } from "@/lib/settings/sections/receipt";
import { storedSaleReceiptFigures } from "@/lib/pos/receipt-figures";
import { saleTableOf } from "@/lib/pos/sale-table";
import type { SaleDetail } from "@/lib/sales/sale-read";

/**
 * The sale's receipt as the customer gets it (main-app F2's
 * `posReceiptTemplate`, on the sale and M2's receipt template; N1 words it in
 * the recipient's language and adds the slip a PDF is printed from):
 *
 * - `receiptEmailHtml`: the email body — the business's logo and name, the
 *   branch's lines, the items, the totals, the payments, what is still owed.
 * - `receiptSlipHtml`: the same receipt as the till prints it, at the paper
 *   width of Settings → Receipt, for `printHtmlToPdf` (the attachment).
 *
 * Both are pure: the caller passes the translator, so every label is the
 * locale file's, and `tests/notification-templates.test.ts` renders them in
 * all 18 locales.
 */
export interface ReceiptParts {
  sale: SaleDetail;
  template: ReceiptTemplate;
  t: NotificationTranslator;
  /** A tender's name in this language ("Cash", "Card", a gift card). */
  tenderLabel: (method: string) => string;
  /**
   * The email's own words under the receipt, from its template (Marketing →
   * Templates): paragraphs in place of "Keep this receipt number for
   * returns." and the owner's button. Absent: that line alone.
   */
  words?: { paragraphs?: readonly string[]; button?: { label: string; url: string } | null };
}

interface ReceiptRows {
  money: (value: number) => string;
  date: string;
  lines: Array<{ name: string; detail: string; amount: string }>;
  totals: Array<{ label: string; value: string; strong?: boolean }>;
  payments: Array<{ label: string; value: string }>;
  due: { label: string; value: string } | null;
  /** v1.1 (W5-T2): the table a restaurant sale was made on ("Table T4"), under the receipt number; none for a sale without one, or with Settings → Receipt's "Show the table number" off. */
  table: { label: string; value: string } | null;
}

/** The sale's table (`extras.table`, read from the tab it paid), unless Settings → Receipt turns it off; a template from before the option shows it. */
function tableOf({ sale, template, t }: ReceiptParts): ReceiptRows["table"] {
  if (template.showTableNumber === false) return null;
  const table = saleTableOf(sale);
  return table ? { label: t("emails.receipt.table", "Table"), value: table.name } : null;
}

function receiptRows(parts: ReceiptParts): ReceiptRows {
  const { sale, t, tenderLabel } = parts;
  const money = (value: number) => formatCurrency(value, sale.currency);
  const date = new Intl.DateTimeFormat(t.locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(sale.soldAt));
  // The paper receipt's figures (lib/pos/receipt-figures.ts): shelf prices, every markdown
  // once, and the rows adding up to the total (Q1: the email printed net figures of its own).
  const figures = storedSaleReceiptFigures(sale);
  const lines = figures.lines.map((line) => ({
    name: line.name,
    detail: `${line.quantity}${line.unit ? ` ${line.unit}` : ""} × ${money(line.price)}${line.discount ? ` (−${money(line.discount)})` : ""}${
      // G11: the batches the units came from.
      (line.batches ?? [])
        .map((batch) => {
          const made = batch.manufactured ? t("emails.receipt.manufactured", "mfg {day}", { day: batch.manufactured }) : "";
          const expires = batch.expiry ? t("emails.receipt.expires", "exp {day}", { day: batch.expiry }) : "";
          const days = [made, expires].filter(Boolean).join(", ");
          // A batch known only by its expiry reads as its days alone.
          if (!shownBatchNumber(batch.number, batch.expiry)) return days ? ` · ${days}` : "";
          return ` · ${t("emails.receipt.batch", "Batch {number}", { number: batch.number })}${days ? ` (${days})` : ""}`;
        })
        .join("")
    }${(line.serials ?? []).map((unit) => ` · ${[unit.serial, unit.serial2].filter(Boolean).join(" / ")}`).join("")}${
      // A combo: what is in the bag (docs/COMBO_PLAN.md P9).
      (line.parts ?? []).map((part) => ` · ${part.unit ? `${part.name} ${part.quantity} ${part.unit}` : `${part.name} × ${part.quantity}`}`).join("")
    }`,
    amount: money(line.amount),
  }));
  const totals: ReceiptRows["totals"] = [{ label: t("emails.receipt.subtotal", "Subtotal"), value: money(figures.subtotal) }];
  if (figures.discount > 0) totals.push({ label: t("emails.receipt.discount", "Discount"), value: `-${money(figures.discount)}` });
  if (figures.taxMode === "exempt") {
    if (figures.tax > 0) totals.push({ label: t("emails.receipt.taxExempt", "Tax exempt"), value: `-${money(figures.tax)}` });
  } else if (figures.tax > 0) {
    totals.push({ label: figures.taxMode === "included" ? t("emails.receipt.taxIncluded", "Tax included") : t("emails.receipt.tax", "Tax"), value: money(figures.tax) });
  }
  if (figures.rounding) totals.push({ label: t("emails.receipt.rounding", "Rounding"), value: money(figures.rounding) });
  totals.push({ label: t("emails.receipt.total", "Total"), value: money(figures.total), strong: true });
  const payments = sale.tenders.map((tender) => ({ label: tenderLabel(tender.method), value: money(tender.amount) }));
  const change = sale.tenders.reduce((sum, tender) => sum + (tender.change ?? 0), 0);
  if (change > 0) payments.push({ label: t("emails.receipt.change", "Change"), value: money(change) });
  const due =
    sale.due > 0
      ? {
          label: sale.dueKind === "credit" ? t("emails.receipt.onAccount", "On account") : t("emails.receipt.stillToPay", "Still to pay"),
          value: money(sale.due),
        }
      : null;
  return { money, date, lines, totals, payments, due, table: tableOf(parts) };
}

export function receiptEmailHtml(parts: ReceiptParts): string {
  const { sale, template, t } = parts;
  const rows = receiptRows(parts);
  const dir = t.direction;
  const end = dir === "rtl" ? "left" : "right";
  const lineRows = rows.lines
    .map(
      (line) =>
        `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${escapeHtml(line.name)}<br/><span style="color:#666;font-size:12px">${escapeHtml(line.detail)}</span></td><td style="padding:6px 0;border-bottom:1px solid #eee;text-align:${end};white-space:nowrap">${escapeHtml(line.amount)}</td></tr>`,
    )
    .join("");
  const totalRow = (label: string, value: string, strong = false) =>
    `<tr><td style="padding:4px 0;${strong ? "font-weight:700" : "color:#555"}">${escapeHtml(label)}</td><td style="padding:4px 0;text-align:${end};${strong ? "font-weight:700" : ""}">${escapeHtml(value)}</td></tr>`;
  const meta = [template.address, template.phone, template.email].filter(Boolean).map((line) => `<div>${escapeHtml(line)}</div>`).join("");

  return `<!doctype html><html lang="${t.locale}" dir="${dir}"><body style="margin:0;background:#f4f4f5;font-family:Helvetica,Arial,sans-serif;color:#111">
<div style="max-width:520px;margin:24px auto;background:#fff;border-radius:12px;padding:24px" dir="${dir}">
  ${template.logoUrl ? `<img src="${escapeHtml(template.logoUrl)}" alt="" style="max-height:48px;margin-bottom:12px"/>` : ""}
  <h1 style="margin:0;font-size:20px">${escapeHtml(template.businessName)}</h1>
  <div style="color:#666;font-size:13px;margin-top:4px">${meta}${template.branchName ? `<div>${escapeHtml(template.branchName)}</div>` : ""}</div>
  ${template.header ? `<p style="font-size:13px;white-space:pre-wrap">${escapeHtml(template.header)}</p>` : ""}
  <table style="width:100%;margin-top:16px;font-size:14px;border-collapse:collapse">
    <tr><td style="color:#555">${escapeHtml(t("emails.receipt.receiptNumber", "Receipt {number}", { number: sale.number }))}</td><td style="text-align:${end};color:#555">${escapeHtml(rows.date)}</td></tr>${
      rows.table ? `<tr><td style="color:#555">${escapeHtml(rows.table.label)}</td><td style="text-align:${end};font-weight:700">${escapeHtml(rows.table.value)}</td></tr>` : ""
    }
  </table>
  <table style="width:100%;margin-top:12px;font-size:14px;border-collapse:collapse">${lineRows}</table>
  <table style="width:100%;margin-top:12px;font-size:14px;border-collapse:collapse">
    ${rows.totals.map((row) => totalRow(row.label, row.value, row.strong)).join("")}
    ${rows.payments.map((row) => totalRow(row.label, row.value)).join("")}
    ${rows.due ? totalRow(rows.due.label, rows.due.value, true) : ""}
  </table>
  ${(parts.words?.paragraphs ?? [t("emails.receipt.keepNumber", "Keep this receipt number for returns.")])
    .map((paragraph) => `<p style="font-size:13px;color:#555;margin-top:16px">${escapeHtml(paragraph).replace(/\n/g, "<br/>")}</p>`)
    .join("")}${
    parts.words?.button
      ? `<p style="margin:16px 0 4px"><a href="${escapeHtml(parts.words.button.url)}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${escapeHtml(parts.words.button.label)}</a></p>`
      : ""
  }
  ${template.footer ? `<p style="font-size:13px;color:#555;white-space:pre-wrap;margin-top:16px">${escapeHtml(template.footer)}</p>` : ""}
</div></body></html>`;
}

/** The receipt at the till's paper width, as a page for the PDF printer. */
export function receiptSlipHtml(parts: ReceiptParts): string {
  const { sale, template, t } = parts;
  const rows = receiptRows(parts);
  const width = template.paperWidth === 58 ? "50mm" : "72mm";
  const row = (label: string, value: string, strong = false) =>
    `<div class="r${strong ? " b" : ""}"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`;
  const heading = [template.address, template.phone, template.branchName].filter(Boolean);
  return `<!doctype html><html lang="${t.locale}" dir="${t.direction}"><head><meta charset="utf-8"><title>${escapeHtml(sale.number)}</title>
<style>@page{size:A5;margin:10mm}body{font-family:ui-monospace,Menlo,Consolas,'Noto Sans Mono','Noto Sans','Noto Sans Bengali',monospace;font-size:11px;width:${width};margin:0 auto;color:#000;background:#fff}
h1{font-size:14px;text-align:center;margin:0 0 2px}p{text-align:center;margin:2px 0}.r{display:flex;justify-content:space-between;gap:8px;padding:1px 0}.b{font-weight:700}
.dash{border-top:1px dashed #000;margin:6px 0}.n{color:#333;font-size:10px}img{display:block;margin:0 auto 4px;max-height:40px;max-width:100%}</style></head><body>
${template.logoUrl ? `<img src="${escapeHtml(template.logoUrl)}" alt=""/>` : ""}
<h1>${escapeHtml(template.businessName)}</h1>
${heading.map((line) => `<p>${escapeHtml(String(line))}</p>`).join("")}
${template.header ? `<p>${escapeHtml(template.header)}</p>` : ""}
<div class="dash"></div>
${row(t("emails.receipt.receiptNumber", "Receipt {number}", { number: sale.number }), rows.date)}${
  rows.table ? `<div class="r"><span>${escapeHtml(rows.table.label)}</span><span class="b">${escapeHtml(rows.table.value)}</span></div>` : ""
}
<div class="dash"></div>
${rows.lines.map((line) => `${row(line.name, line.amount)}<div class="n">${escapeHtml(line.detail)}</div>`).join("")}
<div class="dash"></div>
${rows.totals.map((total) => row(total.label, total.value, total.strong)).join("")}
${rows.payments.map((payment) => row(payment.label, payment.value)).join("")}
${rows.due ? row(rows.due.label, rows.due.value, true) : ""}
<div class="dash"></div>
<p>${escapeHtml(t("emails.receipt.keepNumber", "Keep this receipt number for returns."))}</p>
${template.footer ? `<p>${escapeHtml(template.footer)}</p>` : ""}
</body></html>`;
}
