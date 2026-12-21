"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { STATUS_CLASSES, STATUS_FILLED, STATUS_ICON_CLASSES, type StatusEntry } from "@/lib/status-registry";
import { kitFallback } from "./kit-text";

/**
 * K0 StatusMark: a state the registry does not hold yet (a schedule line, a delivery, a job stage) drawn exactly like
 * `StatusBadge`: `pill` and `cell` use the same classes from `STATUS_CLASSES` (DESIGN §4.2). A domain task passes its
 * own `StatusEntry` map and never picks a colour by hand. Never colour alone: icon and word always. No dots (owner,
 * 27 Nov, B10): `dot` is kept so older callers compile and draws the pill; new code asks for `pill` or `cell`.
 */
export function StatusMark({
  entry,
  look = "pill",
  label,
  detail,
  className,
}: {
  entry: StatusEntry;
  /** `dot` is a deprecated spelling of `pill`. */
  look?: "pill" | "cell" | "dot";
  /** Overrides the word when the page already has the right one. */
  label?: React.ReactNode;
  /** A trailing detail: "· 12 days". */
  detail?: React.ReactNode;
  className?: string;
}) {
  const t = useTranslations();
  const classes = STATUS_CLASSES[entry.family];
  const Icon = entry.icon;
  const word = label ?? (t.has(entry.labelKey) ? t(entry.labelKey) : (kitFallback(entry.labelKey) ?? entry.labelKey));
  const tail = detail ? <span className="font-normal">{detail}</span> : null;

  if (look === "cell") {
    return (
      <span
        data-slot="status-mark"
        data-look="cell"
        data-family={entry.family}
        className={cn("inline-flex min-w-0 items-center gap-1.5 text-small font-medium", classes.ink, className)}
      >
        <Icon aria-hidden className={cn("size-4 shrink-0", STATUS_ICON_CLASSES[entry.family])} />
        <span className="truncate">
          {word}
          {tail ? <> {tail}</> : null}
        </span>
      </span>
    );
  }

  return (
    <span
      data-slot="status-mark"
      data-look="pill"
      data-family={entry.family}
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 whitespace-nowrap rounded-badge border px-2 py-0.5 text-caption font-medium",
        classes.soft,
        classes.ink,
        classes.line,
        className,
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {word}
      {tail ? <> {tail}</> : null}
    </span>
  );
}
