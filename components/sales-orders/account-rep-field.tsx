"use client";

import { useEffect, useState } from "react";
import { Label } from "@/components/restaurant/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { so } from "./so-api";
import { useSoText } from "./so-text";

/**
 * CG3 W3-T9 (COM-SO9, G6.9): the customer form's "Account rep" (a staff member, or "No rep"). Shown with `customers.edit`.
 * Orders and quotations take the rep from the customer. The call site is the customer form's profile card (join note).
 */
export function AccountRepField({ value, onChange, id = "customer-account-rep", disabled }: { value: string | null; onChange: (value: string | null) => void; id?: string; disabled?: boolean }) {
  const st = useSoText();
  const [reps, setReps] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    so<{ reps: Array<{ id: string; name: string }> }>("/api/v1/sales-orders-form")
      .then((form) => setReps(form.reps))
      .catch(() => setReps([]));
  }, []);
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{st("form.accountRep", "Account rep")}</Label>
      <NativeSelect id={id} value={value ?? ""} disabled={disabled} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">{st("form.noRep", "No rep")}</option>
        {reps.map((rep) => (
          <option key={rep.id} value={rep.id}>
            {rep.name}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
