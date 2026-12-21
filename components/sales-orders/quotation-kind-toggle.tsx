"use client";

import { useSoText } from "./so-text";
import { PlainButton } from "@/components/restaurant/ui/button";

export type QuotationKind = "quotation" | "pro_forma";

/**
 * CG3 W3-T9 (COM-SO8, G6.6): the segmented control at the top of the quotation form, "Quotation · Pro forma invoice". A pro
 * forma has its own series (PF-0001), the title "Pro forma invoice" and, on print, the shop's bank details. The kind is
 * chosen when the document is made and cannot change after (`disabled`).
 */
export function QuotationKindToggle({ value, onChange, disabled }: { value: QuotationKind; onChange: (value: QuotationKind) => void; disabled?: boolean }) {
  const st = useSoText();
  const options: Array<[QuotationKind, string]> = [
    ["quotation", st("quote.quotation", "Quotation")],
    ["pro_forma", st("quote.proForma", "Pro forma invoice")],
  ];
  return (
    <div role="radiogroup" aria-label={st("quote.kind", "Kind")} className="grid w-full max-w-sm grid-cols-2 gap-1 rounded-control border border-border p-1">
      {options.map(([key, label]) => (
        <PlainButton key={key} type="button" role="radio" aria-checked={value === key} disabled={disabled} onClick={() => onChange(key)} className={`rounded-sm px-3 py-1.5 text-small font-medium disabled:opacity-60 ${value === key ? "bg-action-soft text-action-ink" : "text-ink-2 hover:bg-muted"}`}>
          {label}
        </PlainButton>
      ))}
    </div>
  );
}
