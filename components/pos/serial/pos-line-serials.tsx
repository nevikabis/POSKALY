"use client";

import { useTranslations } from "next-intl";
import { ScanLine } from "@/components/icons/i/scan-line";
import type { POSCartItem } from "@/lib/pos/pos-types";
import { cn } from "@/lib/utils";

/**
 * CRM 2 P36 (X2-B): under a cart line of an item with serial numbers, the
 * serials (IMEI) its units carry, or how many are still to scan. Tapping it
 * opens the line's serial dialog.
 */
export function POSLineSerials({ item, onEdit }: { item: POSCartItem; onEdit: () => void }) {
  const t = useTranslations("pos.serial");
  if (!item.trackSerials) return null;
  const serials = item.serials ?? [];
  const short = serials.length !== item.quantity;
  return (
    <button
      type="button"
      onClick={onEdit}
      className={cn(
        "mt-1.5 flex w-full flex-wrap items-center gap-1 rounded-md border px-1.5 py-1 text-left text-[11px]",
        short ? "border-amber-400/60 bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300" : "border-border/60 text-muted-foreground hover:bg-muted/40",
      )}
      data-testid={`pos-line-serials-${item.id}`}
    >
      <ScanLine className="h-3 w-3 shrink-0" aria-hidden />
      {serials.map((serial) => (
        <span key={serial} className="font-mono">
          {serial}
        </span>
      ))}
      {short ? <span className="font-medium">{t("toScan", { count: serials.length, total: item.quantity })}</span> : null}
    </button>
  );
}
