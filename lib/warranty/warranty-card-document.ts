import type { ExportColumn, ExportRow, ReportDocument } from "@/lib/exports/report-document";
import type { WarrantyCardView } from "./warranty-cards";

/**
 * BT T1 Electronics (D-769): a sale's warranty cards as one printed sheet, the claim slip's way (./warranty-slip.ts, the
 * report document path the worker prints): the sale, the customer and, per card, its number, the item, the serial (and
 * the second IMEI), the purchase day, the months and the last covered day, with the terms and a line for the shop's stamp.
 * Pure: the caller hands the reader's translator (English for a word not translated yet).
 */

export function warrantyCardsDocument(
  cards: readonly WarrantyCardView[],
  ctx: { businessName: string; locale: string; direction: "ltr" | "rtl"; generatedAt: string; t: (key: string, fallback: string, values?: Record<string, string | number>) => string },
): ReportDocument {
  const t = ctx.t;
  const first = cards[0];
  const columns: ExportColumn[] = [
    { key: "card", label: t("warranty.card.number", "Card"), kind: "text" },
    { key: "item", label: t("warranty.card.item", "Item"), kind: "text" },
    { key: "serial", label: t("warranty.card.serial", "Serial / IMEI"), kind: "text" },
    { key: "bought", label: t("warranty.card.bought", "Bought on"), kind: "text" },
    { key: "months", label: t("warranty.card.months", "Months"), kind: "text" },
    { key: "until", label: t("warranty.card.until", "Covered until"), kind: "text" },
  ];
  const state = (card: WarrantyCardView) =>
    card.state === "returned" ? ` (${t("warranty.card.returned", "returned")})` : card.state === "void" ? ` (${t("warranty.card.void", "void")})` : "";
  const rows: ExportRow[] = cards.map((card) => ({
    cells: {
      card: card.number,
      item: `${card.itemName}${card.qty !== 1 ? ` × ${card.qty}` : ""}${state(card)}`,
      serial: [card.serial, card.serial2].filter(Boolean).join(" / "),
      bought: card.purchaseDay,
      // BT T3 Electronics (D-771): a warranty that runs from the unit's activation says so.
      months: card.warrantyFrom ? `${card.warrantyMonths} · ${t("warranty.card.fromActivation", "from activation {day}", { day: card.warrantyFrom })}` : String(card.warrantyMonths),
      until: card.expiresOn,
    },
  }));
  return {
    title: t("warranty.card.title", "Warranty card"),
    business: ctx.businessName,
    meta: [
      ...(first ? [{ label: t("warranty.card.sale", "Sale"), value: `${first.saleNumber} · ${first.purchaseDay}` }] : []),
      ...(first?.customer.name ? [{ label: t("warranty.card.customer", "Customer"), value: first.customer.name }] : []),
    ],
    currency: "",
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [
      {
        columns,
        rows,
        note: [
          t("warranty.card.terms", "Bring this card and the unit for a claim. The warranty covers faults in use, not damage, water or opened seals, until the day shown."),
          t("warranty.card.stamp", "Shop's stamp and signature: ____________________"),
        ].join("\n"),
      },
    ],
    footer: ctx.generatedAt,
    filename: `warranty-card-${first?.saleNumber ?? "sale"}`,
  };
}
