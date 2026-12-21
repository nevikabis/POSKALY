"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Button } from "@/components/ui/button";

interface InventorySaveBarProps {
  open: boolean;
  count: number;
  isSaving: boolean;
  onDiscard: () => void;
  onSave: () => void;
}

/**
 * Bottom bar shown while inline stock edits are pending (main-app's
 * `InventorySaveBar`, as is).
 *
 * Centered over the table rather than pinned to a corner, so it never covers
 * the pagination controls or the last row. Warns before the tab is closed and
 * supports Cmd/Ctrl+S to save, Escape to discard.
 */
export function InventorySaveBar({ open, count, isSaving, onDiscard, onSave }: InventorySaveBarProps) {
  const tSafe = useFallbackTranslator(useTranslations());

  // Guard against losing edits to a tab close / reload.
  useEffect(() => {
    if (!open) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (!isSaving) onSave();
        return;
      }
      // Don't hijack Escape from an open dropdown/dialog above the bar.
      if (event.key === "Escape" && !isSaving && !event.defaultPrevented) {
        onDiscard();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isSaving, onSave, onDiscard]);

  if (!open) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4 sm:bottom-6"
    >
      <div className="pointer-events-auto flex w-full max-w-lg items-center gap-3 rounded-card border border-border bg-card p-2 ps-4 shadow-e3 duration-200 animate-in fade-in slide-in-from-bottom-4">
        <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-status-warning" />

        <div className="min-w-0 flex-1">
          <p className="truncate text-small font-medium leading-tight">{tSafe("inventory.saveBar.unsaved", "{count, plural, one {# unsaved change} other {# unsaved changes}}", { count })}</p>
          <p className="hidden truncate text-caption leading-tight text-ink-3 sm:block">
            {tSafe("inventory.saveBar.hint", "Press Esc to discard, Ctrl+S to save")}
          </p>
        </div>

        <Button
          variant="quiet"
          size="sm"
          onClick={onDiscard}
          disabled={isSaving}
          className="shrink-0"
        >
          <RotateCcw className="h-4 w-4 sm:me-1.5" />
          <span className="hidden sm:inline">{tSafe("inventory.saveBar.discard", "Discard")}</span>
        </Button>

        <Button size="sm" onClick={onSave} disabled={isSaving} className="shrink-0">
          {isSaving && <Loader2 className="me-1.5 h-4 w-4 animate-spin" />}
          {isSaving ? tSafe("inventory.saveBar.saving", "Saving…") : tSafe("inventory.saveBar.save", "Save")}
        </Button>
      </div>
    </div>
  );
}
