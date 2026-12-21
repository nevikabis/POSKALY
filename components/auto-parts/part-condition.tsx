"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/restaurant/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";

/**
 * BT HP2 (D-750): a part's condition (the auto parts specification's Genuine, Aftermarket, Used, Reconditioned) as a badge,
 * and the filter by it, shared by the till's vehicle search and Part number dialog. Nothing when the part says none.
 */
export const PART_CONDITIONS = ["Genuine", "Aftermarket", "Used", "Reconditioned"] as const;

const VARIANT: Record<string, "success" | "secondary" | "warning" | "outline"> = { Genuine: "success", Aftermarket: "secondary", Used: "warning", Reconditioned: "outline" };

export function PartConditionBadge({ condition }: { condition: string | null | undefined }) {
  const t = useTranslations("autoParts.condition");
  if (!condition || !(PART_CONDITIONS as readonly string[]).includes(condition)) return null;
  return (
    <Badge variant={VARIANT[condition] ?? "outline"} data-part-condition={condition}>
      {t(condition)}
    </Badge>
  );
}

export function PartConditionFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations("autoParts.condition");
  return (
    <NativeSelect aria-label={t("filter")} value={value} onChange={(event) => onChange(event.target.value)} data-testid="auto-parts-condition-filter">
      <option value="">{t("any")}</option>
      {PART_CONDITIONS.map((condition) => (
        <option key={condition} value={condition}>
          {t(condition)}
        </option>
      ))}
    </NativeSelect>
  );
}
