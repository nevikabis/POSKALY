"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";

interface POSHoldOrderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Returns false when the sale could not be parked, so the dialog stays open over an unsaved cart. */
  onHold: (label: string) => boolean;
  itemCount: number;
}

/** Park the sale with an optional label (main-app's hold-order-dialog). */
export function POSHoldOrderDialog({ open, onOpenChange, onHold, itemCount }: POSHoldOrderDialogProps) {
  const t = useTranslations("pos.hold");
  const [label, setLabel] = React.useState("");

  useApplyOnChange([open], () => {
    if (open) setLabel("");
  });

  if (!open) return null;
  const canHold = itemCount > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("title")} className="bg-background w-full max-w-md rounded-2xl border shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300">
        <div className="flex items-start justify-between px-5 pt-5 pb-2">
          <div>
            <h2 className="text-base font-semibold">{t("title")}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("description")}</p>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full -mr-2 -mt-1" onClick={() => onOpenChange(false)} aria-label={t("cancel")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <form
          className="px-5 pb-5 pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (canHold && onHold(label.trim())) onOpenChange(false);
          }}
        >
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t("placeholder")}
            aria-label={t("label")}
            className="h-11 rounded-xl border-primary/50 text-sm focus-visible:border-primary focus-visible:ring-primary/30"
            autoFocus
            maxLength={120}
          />
        </form>
        <div className="flex items-center justify-end gap-2 border-t px-5 py-4">
          <Button variant="ghost" onClick={() => onOpenChange(false)} className="rounded-xl">
            {t("cancel")}
          </Button>
          <Button
            disabled={!canHold}
            onClick={() => {
              if (onHold(label.trim())) onOpenChange(false);
            }}
            className="rounded-xl px-5"
          >
            {t("confirm")}
          </Button>
        </div>
      </div>
    </div>
  );
}
