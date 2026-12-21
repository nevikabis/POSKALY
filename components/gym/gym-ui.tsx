"use client";

import type { ComponentProps, ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export interface RowAction {
  label: string;
  onSelect: () => void;
  destructive?: boolean;
  testId?: string;
}

/** A row's lesser actions behind one "More actions" button; nothing when there are none. `label` says whose row it is. */
export function RowMenu({ label, actions }: { label: string; actions: ReadonlyArray<RowAction | false | null | undefined> }) {
  const shown = actions.filter((action): action is RowAction => Boolean(action));
  if (shown.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton label={label}>
          <Ellipsis aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {shown.map((action) => (
          <DropdownMenuItem key={action.label} variant={action.destructive ? "destructive" : "default"} onSelect={action.onSelect} data-testid={action.testId}>
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Ported from posmic (POS-107): what the server refused, at the top of a dialog that stays open with what was typed. */
export function DialogProblem({ children }: { children: ReactNode }) {
  return children ? <p className="mt-4 rounded-field border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink" role="alert">{children}</p> : null;
}

/** Ported from posmic (POS-107 S6): a number field with its unit at its end ("kg", "m", "BDT"); the unit is not part of what is typed. */
export function UnitInput({ unit, className, ...props }: ComponentProps<typeof Input> & { unit: string }) {
  return (
    <div className="relative">
      <Input className={cn("pe-12", className)} {...props} />
      <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-small text-ink-3" aria-hidden>{unit}</span>
    </div>
  );
}

/** The dialog's two buttons: Cancel, then the filled verb (a submit of the form `formId`). */
export function DialogFoot({ formId, cancel, verb, onCancel, busy, disabled }: { formId: string; cancel: string; verb: string; onCancel: () => void; busy?: boolean; disabled?: boolean }) {
  return (
    <>
      <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>{cancel}</Button>
      <Button type="submit" form={formId} loading={busy} disabled={disabled}>{verb}</Button>
    </>
  );
}

/** A dialog's foot whose verb runs a handler instead of submitting a form. */
/** Gym & Club fixes (F26): `missing` says what keeps the button off (shown beside it while it is), so it never just stays grey. */
export function DialogActions({ cancel, verb, onCancel, onConfirm, disabled, missing }: { cancel: string; verb: ReactNode; onCancel: () => void; onConfirm: () => void; disabled?: boolean; missing?: string | null }) {
  return (
    <>
      {disabled && missing ? <span className="me-auto text-small text-ink-3" role="status" data-testid="gym-dialog-missing">{missing}</span> : null}
      <Button type="button" variant="secondary" onClick={onCancel}>{cancel}</Button>
      <Button type="button" onClick={onConfirm} disabled={disabled}>{verb}</Button>
    </>
  );
}

/** The customer picker with a visible label, as the other fields of a form have one. */
export function CustomerField({ value, onChange, className }: { value: PickedCustomer | null; onChange: (customer: PickedCustomer | null) => void; className?: string }) {
  const t = useTranslations("gym.common");
  return (
    <div className={className ?? "space-y-1.5"}>
      <Label>{t("customer")}</Label>
      <CustomerPicker value={value} onChange={onChange} />
    </div>
  );
}
