"use client";

import { Award } from "@/components/icons/i/award";
import { useTranslations } from "next-intl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BADGE_COLOURS, type BadgeColour } from "@/lib/marketing/marketing-values";
import { cn } from "@/lib/utils";

/**
 * A customer's badges (docs/CRM_PLAN.md §4.3, D2, P6–P8): their loyalty tier
 * and their customer group, side by side, each in the colour the owner gave
 * it: **Sumon Ahmed `Platinum` `VIP`**.
 *
 * - `tier` is null while loyalty is off (P7, `tierView`): only the group shows.
 * - `audience="customer"`, for a screen the customer sees (the customer
 *   display), never shows the group (P6): a group's name is often the
 *   business's own word for them ("Pays late", "Staff"). The tier reads as
 *   "Platinum member" there.
 *
 * The colours are the fixed list of `BADGE_COLOURS`, each a pair that reads
 * in the light and the dark theme (P8): never a free hex value.
 */

/** The background and text of each badge colour, light and dark. */
export const BADGE_COLOUR_CLASSES: Record<BadgeColour, string> = {
  slate: "bg-status-neutral-soft text-status-neutral-ink",
  red: "bg-status-danger-soft text-status-danger-ink",
  amber: "bg-status-warning-soft text-status-warning-ink",
  green: "bg-status-success-soft text-status-success-ink",
  teal: "bg-status-cyan-soft text-status-cyan-ink",
  blue: "bg-status-info-soft text-status-info-ink",
  violet: "bg-status-violet-soft text-status-violet-ink",
  pink: "bg-status-danger-soft text-status-danger-ink",
};

/** The swatch of each colour in a picker: the badge's text colour, solid. */
const SWATCH_CLASSES: Record<BadgeColour, string> = {
  slate: "bg-status-neutral",
  red: "bg-status-danger",
  amber: "bg-status-warning",
  green: "bg-status-success",
  teal: "bg-status-cyan",
  blue: "bg-status-info",
  violet: "bg-status-violet",
  pink: "bg-status-danger",
};

/** A group with no colour of its own is grey (P8). */
const NO_COLOUR: BadgeColour = "slate";

export interface CustomerBadge {
  name: string;
  colour: BadgeColour | null;
}

const SIZE_CLASSES = {
  sm: "px-2 py-0.5 text-caption [&>svg]:size-3",
  xs: "px-1.5 py-0 text-micro [&>svg]:size-2.5",
} as const;

export function CustomerBadges({
  tier,
  group,
  size = "sm",
  audience = "staff",
  groupTitle,
  className,
}: {
  tier?: CustomerBadge | null;
  group?: CustomerBadge | null;
  size?: keyof typeof SIZE_CLASSES;
  /** `customer`: a screen the customer sees; the group never shows there. */
  audience?: "staff" | "customer";
  /** A hover text for the group's badge in place of the default (the till says what the group's prices do). */
  groupTitle?: string;
  className?: string;
}) {
  const t = useTranslations("customers.badges");
  const shownGroup = audience === "staff" && group?.name ? group : null;
  if (!tier?.name && !shownGroup) return null;
  const badge = (colour: BadgeColour | null) =>
    cn(
      "inline-flex max-w-full shrink-0 items-center gap-1 truncate rounded-full font-semibold whitespace-nowrap",
      SIZE_CLASSES[size],
      BADGE_COLOUR_CLASSES[colour ?? NO_COLOUR],
    );
  return (
    <span className={cn("inline-flex min-w-0 flex-wrap items-center gap-1", className)} data-testid="customer-badges">
      {tier?.name ? (
        <span className={badge(tier.colour)} data-badge="tier" title={t("tierTitle", { tier: tier.name })}>
          <Award aria-hidden />
          {audience === "customer" ? t("member", { tier: tier.name }) : tier.name}
        </span>
      ) : null}
      {shownGroup ? (
        <span className={badge(shownGroup.colour)} data-badge="group" title={groupTitle ?? t("groupTitle", { group: shownGroup.name })}>
          {shownGroup.name}
        </span>
      ) : null}
    </span>
  );
}

/** The colour's name, for a picker and its screen reader. */
export function useBadgeColourName(): (colour: BadgeColour) => string {
  const t = useTranslations("customers.badges.colours");
  return (colour) => t(colour);
}

/** A colour from the fixed list (P8), as a dropdown with a swatch beside each name. */
export function BadgeColourSelect({
  value,
  onChange,
  label,
  className,
}: {
  value: BadgeColour;
  onChange: (colour: BadgeColour) => void;
  /** What the dropdown chooses, for a screen reader ("Colour of Gold"). */
  label: string;
  className?: string;
}) {
  const colourName = useBadgeColourName();
  return (
    <Select value={value} onValueChange={(next) => onChange(next as BadgeColour)}>
      <SelectTrigger className={cn("w-full", className)} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {BADGE_COLOURS.map((colour) => (
          <SelectItem key={colour} value={colour}>
            <span className="inline-flex items-center gap-2">
              <span aria-hidden className={cn("h-3 w-3 shrink-0 rounded-full", SWATCH_CLASSES[colour])} />
              {colourName(colour)}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
