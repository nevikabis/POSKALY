"use client";

import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { num, useSay, type Say } from "./format";
import type { Check } from "./installments-client";

/** The sentence for one server check (values as `core/installments/installment-rules.ts` writes them). A failed check is a warning, never a stop. */
export function checkText(check: Check, say: Say, fp: (amount: number) => string): string {
  const v = check.values as Record<string, unknown>;
  switch (check.key) {
    case "credit_limit":
      return say("check.creditLimit", "Credit limit · {free} of {limit} free", { free: fp(num(v.free as number)), limit: fp(num(v.limit as string)) });
    case "open_contracts":
      return say("check.openContracts", "Open contracts · {open} of at most {max}", { open: Number(v.open ?? 0), max: Number(v.max ?? 0) });
    case "late_history":
      return Number(v.days ?? 0) === 0 ? say("check.lateNone", "Late payments · none in 12 months") : say("check.lateSome", "Late payments · {days} days late at worst (at most {max})", { days: Number(v.days ?? 0), max: Number(v.max ?? 0) });
    default: {
      const missing = Array.isArray(v.missing) ? (v.missing as string[]) : [];
      return missing.length === 0 ? say("check.details", "Details · ID number and address given") : say("check.detailsMissing", "Details · missing {list}", { list: missing.join(", ") });
    }
  }
}

/** The checks as rows: icon + word + the fact (status is never colour alone). Flagged rows come first. */
export function CheckRows({ checks }: { checks: readonly Check[] }) {
  const say = useSay();
  const fp = useCurrencyFormatter();
  const sorted = [...checks].sort((a, b) => Number(a.passed) - Number(b.passed));
  return (
    <ul className="divide-y divide-border rounded-control border border-border" data-testid="installment-checks">
      {sorted.map((check) => (
        <li key={check.key} className="flex items-center gap-3 px-3 py-2.5 text-body">
          {check.passed ? <CircleCheck className="size-4 shrink-0 text-status-success-ink" aria-hidden /> : <CircleAlert className="size-4 shrink-0 text-status-warning-ink" aria-hidden />}
          <span className="min-w-0 flex-1">{checkText(check, say, fp)}</span>
          <span className={`text-small font-medium ${check.passed ? "text-status-success-ink" : "text-status-warning-ink"}`}>{check.passed ? say("check.passed", "Passed") : say("check.flagged", "Flagged")}</span>
        </li>
      ))}
    </ul>
  );
}
