"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { StatusBadge } from "@/components/common/status-badge";
import { quotationEndsSoon } from "@/lib/sales/quotations/quotation-screens";
import type { QuotationListStatus } from "@/lib/sales/quotations/quotation-types";
import { cn } from "@/lib/utils";

/**
 * Small pieces the quotation screens share (docs/QUOTATION_PLAN.md §4.7): a
 * status's name and badge (Expired among them, read from the last day, P6)
 * and the amber "ends in N days" chip.
 */

const AMBER = "border-transparent bg-status-warning-soft text-status-warning-ink";

export function useQuotationStatusLabel() {
  const t = useTranslations("quotations.screens.status");
  // i18n-prefix: quotations.screens.status.
  return useCallback((status: QuotationListStatus) => t(status), [t]);
}

export function QuotationStatusBadge({ status, className }: { status: QuotationListStatus; className?: string }) {
  const label = useQuotationStatusLabel();
  return <StatusBadge domain="quotation" state={status} label={label(status)} className={className} />;
}

/** An open quotation's last day close: "Ends today", "Ends in 2 days"; nothing further off. */
export function QuotationEndsSoonChip({ daysLeft }: { daysLeft: number | null }) {
  const t = useTranslations("quotations.screens.list");
  if (!quotationEndsSoon(daysLeft)) return null;
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-micro font-medium", AMBER)} data-testid="quotation-ends-soon">
      {daysLeft === 0 ? t("endsToday") : t("endsIn", { days: daysLeft ?? 0 })}
    </span>
  );
}
