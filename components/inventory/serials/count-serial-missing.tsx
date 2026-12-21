"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { apiClient } from "@/lib/api/client";

/**
 * CRM 2 P35 (X2-B): under a count's line of an item with serial numbers,
 * the units on the shelf the count has not scanned yet. At the approval
 * these are the ones written off, so the counter sees them before.
 * `version` changes with each scan of the line, so the list follows it.
 */
export function CountSerialMissing({
  countId,
  locationId,
  productId,
  variantId,
  version,
  colSpan,
}: {
  countId: string;
  locationId: string;
  productId: string;
  variantId: string | null;
  version: string;
  colSpan: number;
}) {
  const t = useTranslations("inventory.serials.count");
  const [missing, setMissing] = useState<string[] | null>(null);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ items: Array<{ serial: string }> }>("/api/serials/shelf", { query: { productId, locationId, countId, ...(variantId ? { variantId } : {}) } })
      .then((data) => {
        if (live) setMissing(data.items.map((item) => item.serial));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [countId, locationId, productId, variantId, version]);

  if (missing === null) return null;
  return (
    <tr className="border-b last:border-0" data-testid={`count-serial-missing-${productId}`}>
      <td colSpan={colSpan} className="pb-2 text-xs">
        {missing.length === 0 ? (
          <span className="text-status-success-ink">{t("allFound")}</span>
        ) : (
          <span className="text-status-warning-ink">
            {t("notFound", { count: missing.length })} <span className="font-mono">{missing.join(", ")}</span>
          </span>
        )}
      </td>
    </tr>
  );
}
