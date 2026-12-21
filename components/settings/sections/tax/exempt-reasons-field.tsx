"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/** The settings API's limits (lib/tax/tax-settings.ts). */
export const MAX_EXEMPT_REASONS = 20;
export const MAX_EXEMPT_REASON_LENGTH = 100;

/**
 * The reasons a cashier picks from when selling tax-free, as an editable list
 * of short lines: change one in place, remove it, or add another. Blank lines
 * are dropped on save (the server trims and de-duplicates too).
 */
export function ExemptReasonsField(props: {
  id: string;
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [pending, setPending] = useState("");
  const reasons = props.value;
  const full = reasons.length >= MAX_EXEMPT_REASONS;

  // `quiet` on blur: leaving the box should not raise a toast.
  const add = (quiet = false) => {
    const reason = pending.trim();
    if (!reason) return;
    if (reasons.some((entry) => entry.trim().toLowerCase() === reason.toLowerCase())) {
      if (!quiet) toast.error(tSafe("settings.tax.reasonDuplicate", "That reason is already in the list"));
      return;
    }
    if (full) return;
    props.onChange([...reasons, reason]);
    setPending("");
  };

  return (
    <div className="space-y-2">
      {reasons.length > 0 ? (
        <ul className="space-y-2">
          {reasons.map((reason, index) => (
            <li key={index} className="flex items-center gap-2">
              <Input
                value={reason}
                maxLength={MAX_EXEMPT_REASON_LENGTH}
                aria-label={tSafe("settings.tax.reasonN", "Reason {n}", { n: index + 1 })}
                className="min-w-0 flex-1"
                onChange={(event) =>
                  props.onChange(reasons.map((entry, at) => (at === index ? event.target.value : entry)))
                }
              />
              <button
                type="button"
                onClick={() => props.onChange(reasons.filter((_, at) => at !== index))}
                className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
                aria-label={tSafe("settings.tax.removeReason", "Remove reason")}
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex items-center gap-2">
        <Input
          id={props.id}
          value={pending}
          maxLength={MAX_EXEMPT_REASON_LENGTH}
          disabled={full}
          placeholder={
            full
              ? tSafe("settings.tax.reasonsFull", "The list is full")
              : tSafe("settings.tax.reasonPlaceholder", "Add a reason, e.g. Diplomatic exemption")
          }
          className="min-w-0 flex-1"
          onChange={(event) => setPending(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
          onBlur={() => add(true)}
        />
        <button
          type="button"
          onClick={() => add()}
          disabled={full || !pending.trim()}
          className="flex size-9 shrink-0 items-center justify-center rounded-full border text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          aria-label={tSafe("settings.tax.addReason", "Add reason")}
        >
          <Plus className="size-4" />
        </button>
      </div>
      <p className="text-muted-foreground text-xs">
        {tSafe("settings.tax.reasonsCount", "{count} of {max} reasons, each up to {length} characters.", {
          count: reasons.length,
          max: MAX_EXEMPT_REASONS,
          length: MAX_EXEMPT_REASON_LENGTH,
        })}
      </p>
    </div>
  );
}
