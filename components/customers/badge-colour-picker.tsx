"use client";

import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BADGE_COLOURS, type BadgeColour } from "@/lib/marketing/marketing-values";

/**
 * The fixed badge colours (docs/CRM_PLAN.md P8) as swatches to pick from, and
 * the classes a badge of each colour takes: each reads in the light and the
 * dark theme, which is why no free hex value is offered. Null is grey.
 */

/** Written out whole so the CSS build keeps every class. */
export const BADGE_COLOUR_CLASSES: Record<BadgeColour, { badge: string; swatch: string }> = {
  slate: { badge: "border-status-neutral-line bg-status-neutral-soft text-status-neutral-ink", swatch: "bg-status-neutral" },
  red: { badge: "border-status-danger-line bg-status-danger-soft text-status-danger-ink", swatch: "bg-status-danger" },
  amber: { badge: "border-status-warning-line bg-status-warning-soft text-status-warning-ink", swatch: "bg-status-warning" },
  green: { badge: "border-status-success-line bg-status-success-soft text-status-success-ink", swatch: "bg-status-success" },
  teal: { badge: "border-status-cyan-line bg-status-cyan-soft text-status-cyan-ink", swatch: "bg-status-cyan" },
  blue: { badge: "border-status-info-line bg-status-info-soft text-status-info-ink", swatch: "bg-status-info" },
  violet: { badge: "border-status-violet-line bg-status-violet-soft text-status-violet-ink", swatch: "bg-status-violet" },
  pink: { badge: "border-status-danger-line bg-status-danger-soft text-status-danger-ink", swatch: "bg-status-danger" },
};

const COLOUR_WORDS: Record<BadgeColour, string> = {
  slate: "Grey",
  red: "Red",
  amber: "Amber",
  green: "Green",
  teal: "Teal",
  blue: "Blue",
  violet: "Violet",
  pink: "Pink",
};

/** A small badge in a colour (grey for null): the group's look on its own page. */
export function ColourBadge({ colour, children, className }: { colour: BadgeColour | null; children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center truncate rounded-full border px-2 py-0.5 text-caption font-medium",
        BADGE_COLOUR_CLASSES[colour ?? "slate"].badge,
        className,
      )}
    >
      {children}
    </span>
  );
}

/** The eight colours as round swatches; "None" leaves the badge grey. */
export function BadgeColourPicker({
  value,
  onChange,
  disabled,
  id,
}: {
  value: BadgeColour | null;
  onChange: (colour: BadgeColour | null) => void;
  disabled?: boolean;
  id?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const name = (colour: BadgeColour) => tSafe(`customers.marketing.colours.${colour}`, COLOUR_WORDS[colour]);
  return (
    <div id={id} role="radiogroup" className="flex flex-wrap items-center gap-2" data-testid="badge-colour-picker">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        role="radio"
        aria-checked={value === null}
        disabled={disabled}
        onClick={() => onChange(null)}
        className={cn("text-ink-2", value === null && "ring-2 ring-action ring-offset-2")}
      >
        {tSafe("customers.marketing.colourNone", "None")}
      </Button>
      {BADGE_COLOURS.map((colour) => (
        <button
          key={colour}
          type="button"
          role="radio"
          aria-checked={value === colour}
          aria-label={name(colour)}
          title={name(colour)}
          disabled={disabled}
          onClick={() => onChange(colour)}
          className={cn(
            "flex h-8 w-8 items-center justify-center rounded-full text-white disabled:opacity-50",
            BADGE_COLOUR_CLASSES[colour].swatch,
            value === colour && "ring-action ring-2 ring-offset-2",
          )}
        >
          {value === colour ? <Check className="h-4 w-4" /> : null}
        </button>
      ))}
    </div>
  );
}
