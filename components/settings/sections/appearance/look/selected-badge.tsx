import { Check } from "@/components/icons/i/check";

/**
 * The mark of a chosen picture card: a check in a 20 px accent disc at the card's corner, so a choice is never shown by an
 * edge colour alone (a lime accent's edge is 1.5:1 on white). The edge itself takes the accent's ink step.
 */
export function SelectedBadge() {
  return (
    <span aria-hidden className="absolute end-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-action text-action-foreground shadow-e1">
      <Check className="size-3" strokeWidth={3} />
    </span>
  );
}
