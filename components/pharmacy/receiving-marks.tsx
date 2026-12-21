"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Snowflake } from "@/components/icons/i/snowflake";
import { MedicineBadges } from "@/components/pharmacy/medicine-badges";
import { api, native } from "@/lib/api/native";
import type { MedicineMarks } from "@/lib/pharmacy/medicine-view";

/**
 * BT T3 Pharmacy (D-759): what receiving shows of a pharmacy's medicines (the goods receipt without an order and an order's
 * receive dialog): each line's badges (Rx, Controlled, High risk, Look-alike, Fridge, Frozen), a cold-chain line under a
 * refrigerated or frozen one, and a banner over the lines counting the cold ones, so they go into the fridge first. Read
 * once per set of products (`pharmacy.medicines.marks`), only at a pharmacy; a failed read shows nothing (receiving goes on).
 */

// BT port: Posify's client has no shell feature list; the marks route answers 403 outside a pharmacy, and a failed read shows nothing.

export function useMedicineMarks(productIds: readonly string[]): Map<string, MedicineMarks> {
  const on = true;
  const key = useMemo(() => [...new Set(productIds)].sort().join(","), [productIds]);
  const [marks, setMarks] = useState<Map<string, MedicineMarks>>(() => new Map());
  useEffect(() => {
    if (!on || !key) return;
    let live = true;
    native(api.GET("/api/v1/pharmacy/medicine-marks", { params: { query: { ids: key } } }))
      .then((answer) => {
        if (live) setMarks(new Map(answer.medicines.map((medicine: MedicineMarks) => [medicine.productId, medicine])));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [on, key]);
  return marks;
}

/** Over the lines: how many are cold. Nothing when none is. */
export function ColdChainBanner({ marks, productIds }: { marks: Map<string, MedicineMarks>; productIds: readonly string[] }) {
  const t = useTranslations("pharmacy.receiving");
  const count = productIds.filter((id) => marks.get(id)?.storage).length;
  if (count === 0) return null;
  return (
    <p className="flex items-start gap-2 rounded-control border border-status-cyan-line bg-status-cyan-soft px-3 py-2 text-sm text-status-cyan-ink" data-cold-chain-banner={count}>
      <Snowflake className="mt-0.5 size-4 shrink-0" aria-hidden />
      {t("coldBanner", { count })}
    </p>
  );
}

/** Under a line's name: its badges, and the cold chain's instruction for a refrigerated or frozen one. */
export function ReceivingLineMarks({ mark }: { mark: MedicineMarks | undefined }) {
  const t = useTranslations("pharmacy.receiving");
  if (!mark) return null;
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5" data-receiving-marks={mark.productId}>
      <MedicineBadges medicine={mark} />
      {mark.storage ? (
        <span className="inline-flex items-center gap-1 text-caption font-medium text-status-cyan-ink" data-cold-chain-line={mark.storage}>
          <Snowflake className="size-3.5" aria-hidden />
          {mark.storage === "frozen" ? t("frozenLine") : t("coldLine")}
        </span>
      ) : null}
    </span>
  );
}
