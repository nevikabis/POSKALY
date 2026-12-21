"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";

interface POSLineNoteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  itemId: string | null;
  itemName: string;
  current: string | null;
  onSave: (itemId: string, note: string | null) => void;
}

/** A note on one line (main-app's line-note-dialog). */
export function POSLineNoteDialog({ open, onOpenChange, itemId, itemName, current, onSave }: POSLineNoteDialogProps) {
  const t = useTranslations("pos.lineNote");
  const [note, setNote] = React.useState("");

  useApplyOnChange([open, current], () => {
    if (open) setNote(current ?? "");
  });

  const handleSave = () => {
    if (!itemId) return;
    const trimmed = note.trim();
    onSave(itemId, trimmed.length > 0 ? trimmed : null);
    onOpenChange(false);
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("title")} className="bg-background w-full max-w-md rounded-2xl border shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300">
        <div className="flex items-start justify-between border-b px-5 py-4">
          <div className="min-w-0 flex-1 pe-2">
            <h2 className="text-base font-semibold">{t("title")}</h2>
            <p className="truncate text-xs text-muted-foreground">{itemName}</p>
          </div>
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 rounded-full" onClick={() => onOpenChange(false)} aria-label={t("close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="p-5">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("placeholder")}
            rows={4}
            maxLength={1000}
            aria-label={t("title")}
            className={cn(
              "border-input bg-background placeholder:text-muted-foreground flex w-full rounded-xl border px-3 py-2.5 text-sm transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 focus-visible:border-primary resize-none",
            )}
            autoFocus
          />
        </div>
        <div className="flex items-center justify-end gap-2 border-t px-5 py-4">
          {current ? (
            <Button
              variant="ghost"
              onClick={() => {
                if (itemId) onSave(itemId, null);
                onOpenChange(false);
              }}
              className="rounded-xl text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              {t("remove")}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={() => onOpenChange(false)} className="rounded-xl">
            {t("cancel")}
          </Button>
          <Button variant="strong" onClick={handleSave} className="rounded-xl px-5">
            <Check className="me-1 h-4 w-4" />
            {t("save")}
          </Button>
        </div>
      </div>
    </div>
  );
}
