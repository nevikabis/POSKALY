"use client";

import * as React from "react";

import { Check } from "@/components/icons/i/check";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { CircleOff } from "@/components/icons/i/circle-off";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { STATUS_CLASSES } from "@/lib/status-registry";
import { cn } from "@/lib/utils";

const MAX_BENEFITS = 3;

interface FeatureSwitchCardBase {
  /** The feature's name ("Gift cards"). */
  title: React.ReactNode;
  /** One line in Ink 2. */
  description?: React.ReactNode;
  /** The pill's words: "On" and "Off". */
  onLabel: string;
  offLabel: string;
  /** "What you get": at most three lines, shown only while off. */
  benefitsTitle?: React.ReactNode;
  benefits?: readonly React.ReactNode[];
  /** A neutral line while off (what the feature still holds). Never a warning: off is a normal state. */
  note?: React.ReactNode;
  /**
   * The one Primary while off: "Turn on gift cards". A string draws a button that calls `onCheckedChange(true)`;
   * a node (a link button) leads to where the feature is switched on.
   */
  turnOn?: React.ReactNode;
  disabled?: boolean;
  id?: string;
  className?: string;
  /** Shown under the header while on (the feature's own first settings). */
  children?: React.ReactNode;
}

/**
 * With a switch: its visible label ("Use gift cards") names it for everyone, and the state is `checked`. Without
 * one (the switch lives on another page and `turnOn` leads there) there is no label and the card reads as off.
 */
type FeatureSwitchCardSwitch =
  | { onCheckedChange: (checked: boolean) => void; switchLabel: string; checked: boolean }
  | { onCheckedChange?: undefined; switchLabel?: undefined; checked?: false };

export type FeatureSwitchCardProps = FeatureSwitchCardBase & FeatureSwitchCardSwitch;

/**
 * One feature, one switch (back-office plan B7): a title, a line, a labelled switch and an On or Off pill. Off is
 * a neutral state, not a warning: the card lists up to three "what you get" lines and offers "Turn on …", and the
 * page hides the settings that depend on it. On, it is just the header, the pill and the switch, with the
 * feature's own settings below it. Warning colour is left for something that is actually blocked.
 */
function FeatureSwitchCard({
  title,
  description,
  switchLabel,
  checked,
  onCheckedChange,
  disabled,
  onLabel,
  offLabel,
  benefitsTitle,
  benefits = [],
  note,
  turnOn,
  id,
  className,
  children,
}: FeatureSwitchCardProps) {
  const own = React.useId();
  const switchId = id ?? `feature-${own}`;
  const on = checked === true;
  const family = on ? STATUS_CLASSES.success : STATUS_CLASSES.neutral;
  const Icon = on ? CircleCheck : CircleOff;
  const lines = benefits.slice(0, MAX_BENEFITS);
  const turnOnButton =
    typeof turnOn === "string" ? (
      <Button type="button" disabled={disabled} onClick={() => onCheckedChange?.(true)}>
        {turnOn}
      </Button>
    ) : (
      turnOn
    );
  return (
    <Card data-slot="feature-switch-card" data-state={on ? "on" : "off"} className={cn("gap-4", className)}>
      <CardHeader className="grid-cols-[1fr_auto]">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CardTitle>{title}</CardTitle>
          <span
            data-slot="feature-state"
            className={cn(
              "inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-caption font-medium",
              family.soft,
              family.ink,
              family.line,
            )}
          >
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {on ? onLabel : offLabel}
          </span>
        </div>
        {onCheckedChange ? (
          <div className="flex items-center gap-2 justify-self-end">
            <label htmlFor={switchId} className="cursor-pointer text-body font-medium text-foreground">
              {switchLabel}
            </label>
            <Switch id={switchId} checked={on} disabled={disabled} onCheckedChange={onCheckedChange} />
          </div>
        ) : null}
        {description ? <CardDescription className="col-span-2">{description}</CardDescription> : null}
      </CardHeader>
      {!on && (lines.length > 0 || note || turnOnButton) ? (
        <CardContent className="space-y-4">
          {lines.length > 0 ? (
            <div>
              {benefitsTitle ? <p className="text-small font-medium text-foreground">{benefitsTitle}</p> : null}
              <ul className={cn("space-y-1.5", benefitsTitle && "mt-2")}>
                {lines.map((line, index) => (
                  <li key={index} className="flex items-start gap-2 text-body text-ink-2">
                    <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-3" />
                    <span className="min-w-0">{line}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {note ? <p className="text-small text-ink-2">{note}</p> : null}
          {turnOnButton ? <div>{turnOnButton}</div> : null}
        </CardContent>
      ) : null}
      {on && children ? <CardContent>{children}</CardContent> : null}
    </Card>
  );
}

export { FeatureSwitchCard };
