"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import {
  STATUS_CLASSES,
  STATUS_FILLED,
  STATUS_ICON_CLASSES,
  statusOf,
  type StatusDomain,
  type StatusEntry,
  type StatusState,
} from "@/lib/status-registry";

/**
 * A status as an icon, a word and a colour, from the one registry (web glow-up, D-504, DESIGN §4.2, P3):
 * every screen shows a sale's, an order's or a leave request's state the same way, with the same word as
 * the phone. Two looks: `pill` (a soft pill, for headers, drawers and cards) and `cell` (icon and word, no
 * pill, for table cells). A state the registry does not know reads "Unknown" in neutral, never blank.
 * `label` overrides the word when a page already has the right one (a count, a vocabulary word).
 */
export function StatusBadge<D extends StatusDomain>({
  domain,
  state,
  look = "pill",
  label,
  showIcon = true,
  className,
}: {
  domain: D;
  state: StatusState<D> | (string & {}) | null | undefined;
  look?: "pill" | "cell";
  label?: React.ReactNode;
  showIcon?: boolean;
  className?: string;
}) {
  const t = useTranslations();
  const entry: StatusEntry = statusOf(domain, state);
  const classes = STATUS_CLASSES[entry.family];
  const Icon = entry.icon;
  const word = label ?? (t.has(entry.labelKey) ? t(entry.labelKey) : String(state ?? ""));

  if (look === "cell") {
    return (
      <span
        data-slot="status"
        data-status={state ?? undefined}
        className={cn("inline-flex min-w-0 items-center gap-1.5 text-small font-medium", classes.ink, className)}
      >
        {showIcon ? <Icon aria-hidden filled={STATUS_FILLED[entry.family]} className={cn("size-4 shrink-0", STATUS_ICON_CLASSES[entry.family])} /> : null}
        <span className="truncate">{word}</span>
      </span>
    );
  }

  return (
    <span
      data-slot="status"
      data-status={state ?? undefined}
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-badge border px-2 py-0.5 text-caption font-medium",
        classes.soft,
        classes.ink,
        classes.line,
        className,
      )}
    >
      {showIcon ? <Icon aria-hidden filled={STATUS_FILLED[entry.family]} className="size-3.5 shrink-0" /> : null}
      {word}
    </span>
  );
}
