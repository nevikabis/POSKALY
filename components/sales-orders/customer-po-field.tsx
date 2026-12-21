"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/restaurant/ui/label";
import { useSoText } from "./so-text";

/**
 * CG3 W3-T9 (COM-SO8, G6.3): the buyer's own purchase order number: text, optional, at most 40 characters, in the customer
 * card of the quotation, sales order and back-office sale forms. No permission gate.
 */
export function CustomerPoField({ value, onChange, id = "customer-po", disabled }: { value: string; onChange: (value: string) => void; id?: string; disabled?: boolean }) {
  const st = useSoText();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{st("form.customerPo", "Customer PO number")}</Label>
      <Input id={id} value={value} maxLength={40} disabled={disabled} onChange={(event) => onChange(event.target.value)} placeholder={st("common.optional", "Optional")} />
    </div>
  );
}
