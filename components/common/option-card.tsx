"use client";

import * as React from "react";
import { Checkbox as CheckboxPrimitive, RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { Check } from "@/components/icons/i/check";

import { cn } from "@/lib/utils";
import { IconTile } from "@/components/common/icon-tile";

// Option cards (DESIGN §4.3): a radio or a checkbox shown as a card, with an optional icon (or picture), a title,
// one line and an optional price. Chosen = the accent edge, the accent soft fill and a check at the end.

const CARD =
  "group relative flex w-full min-w-[200px] cursor-pointer items-start gap-3 rounded-xl border border-border-strong bg-card p-4 text-start shadow-e1 outline-none transition-colors hover:border-ink-3 focus-visible:ring-[3px] focus-visible:ring-ring-soft focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:shadow-none data-[state=checked]:border-action data-[state=checked]:bg-action-soft aria-invalid:border-status-danger";

const OPTION_GRID = "grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3";

export interface OptionCardContent {
  title: React.ReactNode;
  /** One line under the title. */
  description?: React.ReactNode;
  /** A small icon, shown in a tile on the left. */
  icon?: React.ReactNode;
  /** A picture on the left (an img or a drawing); takes the icon's place. */
  picture?: React.ReactNode;
  /** A price or a value on the right ("$40", "+15 min"). */
  price?: React.ReactNode;
}

function CardBody({ title, description, icon, picture, price }: OptionCardContent) {
  return (
    <>
      {picture ? (
        <span className="block size-12 shrink-0 overflow-hidden rounded-control">{picture}</span>
      ) : icon ? (
        <IconTile icon={icon} size="sm" className="size-9 group-data-[state=checked]:bg-card [&_svg:not([class*='size-'])]:size-5" />
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block break-words text-body font-medium text-foreground group-disabled:text-disabled">{title}</span>
        {description ? (
          <span className="mt-0.5 block text-small text-ink-2 group-disabled:text-disabled">{description}</span>
        ) : null}
      </span>
      {price ? (
        <span className="shrink-0 text-body font-medium text-foreground tabular-nums group-disabled:text-disabled">
          {price}
        </span>
      ) : null}
      <span
        aria-hidden="true"
        className="flex size-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-control bg-card text-transparent group-data-[state=checked]:border-action group-data-[state=checked]:bg-action group-data-[state=checked]:text-action-foreground"
      >
        <Check className="size-3.5" strokeWidth={3} />
      </span>
    </>
  );
}

/**
 * The group of option cards that work as radios: one is chosen. Arrow keys move between them. Cards are at least
 * 200 wide and the grid fills as many columns as fit, so a narrow column makes fewer columns, never a card with its
 * words one to a line. Checkbox cards (`OptionCheckCard`) go in an `OptionCardGrid`.
 */
function OptionCardGroup({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Root>) {
  return (
    <RadioGroupPrimitive.Root
      data-slot="option-card-group"
      className={cn(OPTION_GRID, className)}
      {...props}
    />
  );
}

/** The same grid for `OptionCheckCard`s. */
function OptionCardGrid({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="option-card-grid" className={cn(OPTION_GRID, className)} {...props} />;
}

/** An option card as a radio, inside OptionCardGroup. */
function OptionCard({
  title,
  description,
  icon,
  picture,
  price,
  className,
  ...props
}: Omit<React.ComponentPropsWithoutRef<typeof RadioGroupPrimitive.Item>, "title" | "children"> &
  OptionCardContent) {
  return (
    <RadioGroupPrimitive.Item
      data-slot="option-card"
      className={cn(CARD, className)}
      {...props}
    >
      <CardBody title={title} description={description} icon={icon} picture={picture} price={price} />
    </RadioGroupPrimitive.Item>
  );
}

/** An option card as a checkbox: any number can be chosen. Same props as a checkbox (checked, onCheckedChange). */
function OptionCheckCard({
  title,
  description,
  icon,
  picture,
  price,
  className,
  ...props
}: Omit<React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>, "title" | "children"> &
  OptionCardContent) {
  return (
    <CheckboxPrimitive.Root
      data-slot="option-check-card"
      className={cn(CARD, className)}
      {...props}
    >
      <CardBody title={title} description={description} icon={icon} picture={picture} price={price} />
    </CheckboxPrimitive.Root>
  );
}

export { OptionCard, OptionCardGrid, OptionCardGroup, OptionCheckCard };
export type { OptionCardContent as OptionCardProps };
