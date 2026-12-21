import type { ExportColumn, ExportRow, ReportDocument } from "@/lib/exports/report-document";
import type { WarrantyClaimView } from "./warranty-claims";

/**
 * posify-cloud (CG-44, D-497): a warranty claim's slip, the customer's copy:
 * the claim, the unit, the fault as taken in, whether it is in warranty, and
 * every step so far, with a line for the customer's signature. Pure: the
 * caller hands the reader's translator (English for a word not translated yet).
 */

const STATUS: Record<WarrantyClaimView["status"], string> = {
  received: "Received",
  with_supplier: "With supplier",
  repaired: "Repaired",
  replaced: "Replaced",
  refunded: "Refunded",
  rejected: "Rejected",
  returned: "Returned to customer",
};

export function warrantyClaimSlip(
  claim: WarrantyClaimView,
  ctx: { businessName: string; locale: string; direction: "ltr" | "rtl"; generatedAt: string; t: (key: string, fallback: string, values?: Record<string, string | number>) => string },
): ReportDocument {
  const t = ctx.t;
  const status = (value: WarrantyClaimView["status"]) => t(`reports.values.warranty_${value}`, STATUS[value]);
  const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
  const columns: ExportColumn[] = [
    { key: "at", label: t("inventory.warranty.slip.when", "When"), kind: "text" },
    { key: "step", label: t("inventory.warranty.slip.step", "Step"), kind: "text" },
    { key: "note", label: t("inventory.warranty.slip.note", "Note"), kind: "text" },
    { key: "by", label: t("inventory.warranty.slip.by", "By"), kind: "text" },
  ];
  const rows: ExportRow[] = claim.events.map((event) => ({
    cells: {
      at: event.at.slice(0, 16).replace("T", " "),
      step: event.toStatus ? status(event.toStatus) : event.kind === "faulty" ? t("inventory.warranty.slip.faulty", "Faulty unit") : t("inventory.warranty.slip.noteStep", "Note"),
      note: event.note ?? "",
      by: event.byName ?? "",
    },
  }));
  const item = claim.item.variantName ? `${claim.item.name} / ${claim.item.variantName}` : claim.item.name;
  return {
    title: `${t("inventory.warranty.slip.title", "Warranty claim")} ${claim.number}`,
    business: ctx.businessName,
    meta: [
      { label: t("inventory.warranty.slip.opened", "Taken in"), value: day(claim.createdAt) },
      { label: t("inventory.warranty.slip.branch", "Branch"), value: claim.location.name },
      ...(claim.customer.name ? [{ label: t("inventory.warranty.slip.customer", "Customer"), value: [claim.customer.name, claim.customer.phone].filter(Boolean).join(" · ") }] : []),
      { label: t("inventory.warranty.slip.item", "Item"), value: item },
      ...(claim.serial ? [{ label: t("inventory.warranty.slip.serial", "Serial number"), value: claim.serial }] : []),
      ...(claim.sale?.number ? [{ label: t("inventory.warranty.slip.sale", "Sale"), value: `${claim.sale.number}${claim.sale.soldAt ? ` · ${day(claim.sale.soldAt)}` : ""}` }] : []),
      {
        label: t("inventory.warranty.slip.warranty", "Warranty"),
        value: claim.inWarranty
          ? t("inventory.warranty.slip.inWarranty", "In warranty until {day}", { day: claim.warrantyUntil ?? "" })
          : claim.warrantyUntil
            ? t("inventory.warranty.slip.outOfWarranty", "Out of warranty since {day}", { day: claim.warrantyUntil })
            : t("inventory.warranty.slip.noWarranty", "No warranty"),
      },
      { label: t("inventory.warranty.slip.fault", "Fault"), value: claim.fault },
      ...(claim.condition ? [{ label: t("inventory.warranty.slip.condition", "Condition when taken in"), value: claim.condition }] : []),
      { label: t("inventory.warranty.slip.status", "Status"), value: status(claim.status) },
    ],
    currency: "",
    locale: ctx.locale,
    direction: ctx.direction,
    sections: [{ columns, rows, note: t("inventory.warranty.slip.signature", "Customer's signature: ____________________") }],
    footer: ctx.generatedAt,
    filename: `warranty-claim-${claim.number}`,
  };
}
