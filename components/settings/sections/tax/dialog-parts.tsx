"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * The pieces the Tax tab's dialogs (rate, group) are built from, so they read
 * as one family. From main-app's Settings → Shipping dialog fields; these
 * save straight to their API, so the footer says Save rather than Done.
 */

/**
 * The dialog's title bar. It starts where the language starts and keeps
 * clear of the close button.
 */
export function EditDialogHeader({ children }: { children: ReactNode }) {
  return (
    <DialogHeader className="border-b pt-5 pr-12 pb-4 pl-6 text-start sm:text-start">
      {children}
    </DialogHeader>
  );
}

/** Cancel and Save on the right; Save submits the dialog's form. */
export function EditDialogFooter(props: { formId: string; saving: boolean; onCancel: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <DialogFooter className="flex-row items-center justify-end gap-2 border-t px-6 py-4">
      <Button type="button" variant="outline" disabled={props.saving} onClick={props.onCancel}>
        {tSafe("common.cancel", "Cancel")}
      </Button>
      <Button type="submit" form={props.formId} disabled={props.saving}>
        {props.saving ? <Loader2 className="size-4 animate-spin" /> : null}
        {tSafe("common.save", "Save")}
      </Button>
    </DialogFooter>
  );
}

/** A label over its input, with an optional hint under it. */
export function Field(props: { label: string; htmlFor: string; required?: boolean; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={props.htmlFor} data-slot="label" data-required={props.required ? "" : undefined} className="text-sm font-medium">
        {props.label}
      </label>
      {props.children}
      {props.hint ? <p className="text-muted-foreground text-xs">{props.hint}</p> : null}
    </div>
  );
}

/** A switch in a bordered row; the whole row toggles it. */
export function SwitchRow(props: {
  title: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-4 rounded-xl border p-3.5 has-[button:disabled]:cursor-default">
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block text-sm font-medium">{props.title}</span>
        {props.hint ? <span className="text-muted-foreground block text-xs">{props.hint}</span> : null}
      </span>
      <Switch
        checked={props.checked}
        disabled={props.disabled}
        aria-label={props.title}
        onCheckedChange={props.onCheckedChange}
      />
    </label>
  );
}
