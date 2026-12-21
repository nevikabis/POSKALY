"use client";

import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { useTranslations } from "next-intl";
import { marksOf } from "@/lib/restaurant/menu-availability";
import { cn } from "@/lib/utils";

/**
 * CG-07 (D-460): an item's allergens and dietary flags as small marks, on the till's tiles and lines, the kiosk and the
 * kitchen display. `compact` (a tile): the dietary flags' short words and one allergen mark naming them on hover;
 * otherwise every allergen by name. Nothing is drawn when the item has none. POS-032: `size="lg"` is for the kitchen
 * display, read from across the pass: 13 px words with a 14 px icon (the default's 11 px is below the legible floor, D-10);
 * POS-143: there a dietary flag is grey, so the allergen alone is in colour.
 */
export function MenuMarks({
  allergens,
  dietary,
  note,
  compact = false,
  noteChip = false,
  size = "sm",
  className,
}: {
  allergens?: readonly unknown[] | null;
  dietary?: readonly unknown[] | null;
  note?: string | null;
  compact?: boolean;
  /** The allergen note as a chip in the allergen chip's own style (on a picture, where bare text cannot be read). */
  noteChip?: boolean;
  size?: "sm" | "lg";
  className?: string;
}) {
  const t = useTranslations("restaurant.menu");
  const marks = marksOf({ allergens, dietary });
  if (marks.allergens.length === 0 && marks.dietary.length === 0 && !note) return null;
  const allergenNames = marks.allergens.map((key) => t(`allergens.${key}`));
  const allergenText = allergenNames.join(", ");
  const word = size === "lg" ? "text-small leading-5 px-1.5" : "text-micro leading-4 px-1";
  const icon = size === "lg" ? "size-3.5" : "size-3";
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-1 align-middle", className)} data-menu-marks="">
      {marks.dietary.map((key) => (
        <span
          key={key}
          className={cn("rounded border font-semibold", size === "lg" ? "border-border-strong text-ink-2" : "border-status-success-line bg-status-success-soft text-status-success-ink", word)}
          title={t(`dietary.${key}`)}
          aria-label={t(`dietary.${key}`)}
          data-dietary={key}
        >
          {compact ? t(`dietaryShort.${key}`) : t(`dietary.${key}`)}
        </span>
      ))}
      {marks.allergens.length > 0 ? (
        <span
          className={cn("inline-flex items-center gap-0.5 rounded border border-status-warning-line bg-status-warning-soft font-semibold text-status-warning-ink", word)}
          title={`${t("allergensLabel")}: ${allergenText}${note ? ` · ${note}` : ""}`}
          aria-label={`${t("allergensLabel")}: ${allergenText}`}
          data-allergens={marks.allergens.join(",")}
        >
          <TriangleAlert className={cn("shrink-0", icon)} aria-hidden />
          {compact ? marks.allergens.length : allergenText}
        </span>
      ) : null}
      {note && !compact ? (
        noteChip ? (
          <span className="max-w-full truncate rounded border border-status-warning-line bg-status-warning-soft px-1 text-micro font-semibold leading-4 text-status-warning-ink" title={note} data-allergen-note="">
            {note}
          </span>
        ) : (
          <span className="text-micro italic text-status-warning-ink">{note}</span>
        )
      ) : null}
    </span>
  );
}
