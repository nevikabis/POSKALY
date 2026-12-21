"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { ScanLine } from "@/components/icons/i/scan-line";
import Link from "@/components/language/link";
import { cn } from "@/lib/utils";

/**
 * CRM 2 P36–P37 (X2-B): on the Stock page of a business that keeps serials,
 * the way to Inventory → Serial numbers, with the flagged units waiting to
 * be checked.
 */
export function SerialsLink({ flagged }: { flagged: number }) {
  const t = useTranslations("inventory.serials");
  return (
    <Link
      href="/inventory/serials"
      className={cn(
        "mb-3 flex items-center gap-2 rounded-control border px-3 py-2 text-sm hover:bg-muted/40",
        flagged > 0 ? "border-status-warning-line bg-status-warning-soft text-status-warning-ink" : "text-muted-foreground",
      )}
      data-testid="serials-link"
    >
      {flagged > 0 ? <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> : <ScanLine className="h-4 w-4 shrink-0" aria-hidden />}
      {flagged > 0 ? t("page.flaggedLink", { count: flagged }) : t("page.link")}
    </Link>
  );
}
