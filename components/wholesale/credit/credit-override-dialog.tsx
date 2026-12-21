"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { Button } from "@/components/ui/button";
import { useModalFocus } from "@/hooks/use-modal-focus";
import { useCreditT } from "./credit-api";

/**
 * BT Wholesale (D-791): a held customer's credit document (409 `details.creditHold`) is not a dead end. This asks why the
 * hold is lifted (3–500 characters); the caller sends the same request again with `creditOverride: { reason }`. A seat
 * without `customers.credit_hold_override` is then asked for a colleague's PIN (the till's approval dialog). Cancel: cash.
 * `askCreditOverride` opens it; `<CreditOverrideHost />`, mounted once, shows it. Without a host the refusal stands.
 */
export interface CreditHoldDetails {
  kind?: "overdue" | "blacklist" | string | null;
  daysOverdue?: number | null;
  problem?: "held" | "no_permission" | "no_reason" | string;
}

type Opener = (hold: CreditHoldDetails, resolve: (reason: string | null) => void) => void;
let opener: Opener | null = null;

/** The reason typed, or null when cancelled (take cash) or no host is mounted. */
export function askCreditOverride(hold: CreditHoldDetails): Promise<string | null> {
  if (!opener) return Promise.resolve(null);
  const open = opener;
  return new Promise((resolve) => open(hold, resolve));
}

/** A refused answer's `details.creditHold`, or null. */
export function creditHoldOf(json: unknown): CreditHoldDetails | null {
  const details = (json as { details?: { creditHold?: CreditHoldDetails } } | null)?.details;
  return details?.creditHold && typeof details.creditHold === "object" ? details.creditHold : null;
}

export function CreditOverrideHost() {
  const t = useCreditT();
  const modalRef = useModalFocus<HTMLDivElement>();
  const [hold, setHold] = React.useState<CreditHoldDetails | null>(null);
  const [reason, setReason] = React.useState("");
  const resolveRef = React.useRef<((reason: string | null) => void) | null>(null);

  React.useEffect(() => {
    opener = (next, resolve) => {
      resolveRef.current?.(null);
      resolveRef.current = resolve;
      setReason("");
      setHold(next);
    };
    return () => {
      opener = null;
      resolveRef.current?.(null);
      resolveRef.current = null;
    };
  }, []);

  if (!hold || typeof document === "undefined") return null;
  const finish = (value: string | null) => {
    const resolve = resolveRef.current;
    resolveRef.current = null;
    setHold(null);
    resolve?.(value);
  };
  const trimmed = reason.trim();
  const ready = trimmed.length >= 3 && trimmed.length <= 500;
  const why =
    hold.kind === "blacklist"
      ? t("wholesale.credit.override.blacklisted", "This customer is blacklisted for credit.")
      : t("wholesale.credit.override.overdue", "This customer's oldest due is {days} days overdue.", { days: hold.daysOverdue ?? 0 });

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-scrim p-4" onClick={(event) => event.target === event.currentTarget && finish(null)}>
      <div ref={modalRef} role="dialog" aria-modal="true" aria-labelledby="credit-override-title" className="bg-background w-full max-w-sm rounded-2xl border shadow-2xl">
        <form
          className="space-y-4 p-5"
          onKeyDown={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            // A portal's events bubble to the page's own form (the order form): stop them here.
            event.preventDefault();
            event.stopPropagation();
            if (ready) finish(trimmed);
          }}
        >
          <h2 id="credit-override-title" className="flex items-center gap-2 text-base font-semibold">
            <ShieldCheck className="h-4 w-4 text-action-ink" />
            {t("wholesale.credit.override.title", "Credit is on hold")}
          </h2>
          <p className="text-small text-ink-2">{why}</p>
          {hold.problem === "no_reason" ? <p className="text-small text-status-danger-ink" role="alert">{t("wholesale.credit.override.reasonRule", "Give a reason of 3 to 500 characters.")}</p> : null}
          <textarea
            autoFocus
            value={reason}
            maxLength={500}
            rows={3}
            onChange={(event) => setReason(event.target.value)}
            aria-label={t("wholesale.credit.override.reason", "Why is the hold lifted?")}
            placeholder={t("wholesale.credit.override.reason", "Why is the hold lifted?")}
            className="w-full rounded-control border border-border bg-background px-3 py-2 text-small"
          />
          <p className="text-caption text-ink-3">{t("wholesale.credit.override.hint", "Someone allowed to lift a credit hold approves it; it is recorded with the reason.")}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="quiet" className="rounded-control" onClick={() => finish(null)}>
              {t("wholesale.credit.override.cancel", "Cancel: take cash")}
            </Button>
            <Button variant="default" type="submit" className="rounded-control px-5" disabled={!ready}>
              {t("wholesale.credit.override.lift", "Lift the hold")}
            </Button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}
