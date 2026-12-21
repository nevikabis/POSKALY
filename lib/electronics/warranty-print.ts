import { apiClient } from "@/lib/api/client";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { appendPrintFrame, printFrameDocument } from "@/lib/printing/print-frame";
import type { WarrantyCardView } from "@/lib/warranty/warranty-cards";

export async function printSaleWarrantyCards(saleId: string, options: { cardIds?: string[]; locale?: string; serialId?: string } = {}): Promise<void> {
  const { cards } = await apiClient.post<{ cards: WarrantyCardView[] }>("/api/warranty/cards/print", { saleId, ...options });
  if (!cards.length) return;
  const locale = options.locale ?? "en";
  const title = locale === "bn" ? "ওয়ারেন্টি কার্ড" : "Warranty card";
  const escape = (value: string) => value.replace(/[&<>"\u0027]/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "\u0027": "&#39;" })[char] ?? char,
  );
  const content = cards.map((card) => {
    const serial = [card.serial, card.serial2].filter(Boolean).join(" / ");
    const dates = [card.purchaseDay, card.expiresOn].map((day) => formatCalendarDay(day, locale)).join(" – ");
    return `<section><h1>${title}</h1><p>${escape(card.number)}</p><p>${escape(card.itemName)}</p><p><bdi>${escape(serial)}</bdi></p><p>${escape(dates)}</p></section>`;
  }).join("");
  const html = `<!doctype html><html lang="${escape(locale)}"><meta charset="utf-8"><title>${title}</title><style>@page{size:A4;margin:15mm}body{font:14px system-ui}section{border:1px solid;padding:16px;margin-bottom:12px;break-inside:avoid}h1{font-size:18px;margin:0}</style><body>${content}</body></html>`;
  const frame = appendPrintFrame(html, { title });
  const doc = await printFrameDocument(frame);
  if (!doc || !frame.contentWindow) {
    frame.remove();
    throw new Error("Could not prepare the warranty cards for printing");
  }
  frame.contentWindow.addEventListener("afterprint", () => frame.remove(), { once: true });
  frame.contentWindow.print();
}
