"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { StatusBadge } from "@/components/common/status-badge";
import { Badge } from "@/components/ui/badge";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { WarrantyClaim } from "@/lib/warranty/page-data";

/** posify-cloud (CG-44, D-497): the warranty screens' shared pieces: the status and the faulty unit's words, and the badges. */

export type ClaimStatus = WarrantyClaim["status"];
export type FaultyState = NonNullable<WarrantyClaim["faultyState"]>;

export function useClaimStatusLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (status: ClaimStatus) =>
      ({
        received: tSafe("reports.values.warranty_received", "Received"),
        with_supplier: tSafe("reports.values.warranty_with_supplier", "With supplier"),
        repaired: tSafe("reports.values.warranty_repaired", "Repaired"),
        replaced: tSafe("reports.values.warranty_replaced", "Replaced"),
        refunded: tSafe("reports.values.warranty_refunded", "Refunded"),
        rejected: tSafe("reports.values.warranty_rejected", "Rejected"),
        returned: tSafe("reports.values.warranty_returned", "Returned to customer"),
      })[status],
    [tSafe],
  );
}

export function useFaultyLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return useCallback(
    (state: FaultyState) =>
      ({
        held: tSafe("reports.values.faulty_held", "Held"),
        to_supplier: tSafe("reports.values.faulty_to_supplier", "Back to supplier"),
        written_off: tSafe("reports.values.faulty_written_off", "Written off"),
        restocked: tSafe("reports.values.faulty_restocked", "Restocked"),
      })[state],
    [tSafe],
  );
}

export function ClaimStatusBadge({ status, look }: { status: ClaimStatus; look?: "pill" | "cell" }) {
  const label = useClaimStatusLabel();
  return <StatusBadge domain="warrantyClaim" state={status} label={label(status)} look={look} />;
}

export function WarrantyBadge({ inWarranty }: { inWarranty: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <Badge variant={inWarranty ? "success" : "warning"} className="whitespace-nowrap">
      {inWarranty ? tSafe("reports.values.warrantyIn", "In warranty") : tSafe("reports.values.warrantyOut", "Out of warranty")}
    </Badge>
  );
}
