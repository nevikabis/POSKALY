"use client";

import * as React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Clock } from "@/components/icons/i/clock";
import { Button } from "@/components/ui/button";
import { useHydrated } from "@/hooks/use-client-value";
import type { POSRegisterState } from "@/hooks/use-pos-register";
import { readStaleAccepted, staleDrawerReason, writeStaleAccepted } from "@/lib/pos/shift-gate";

interface POSStaleDrawerProps {
  register: POSRegisterState;
  /** Who is working the till now (the switched-in cashier). */
  operatorId: string;
  canClose: boolean;
  /** Another till dialog is up: the prompt waits behind it. */
  suppressed: boolean;
  /** Opens the drawer dialog at the count. */
  onCountAndClose: () => void;
}

/**
 * Shift audit R5 (G11): the till finds a drawer open that is not this
 * cashier's shift today: yesterday's, or a colleague's. It says whose and
 * since when, and the cashier carries on in it (remembered for the tab) or
 * counts and closes it first. Rules in lib/pos/shift-gate.ts.
 */
export function POSStaleDrawer({ register, operatorId, canClose, suppressed, onCountAndClose }: POSStaleDrawerProps) {
  const t = useTranslations("pos.staleDrawer");
  const format = useFormatter();
  const hydrated = useHydrated();
  const session = register.session;
  const sessionKey = session?._id ?? session?.sessionKey ?? "";
  const [accepted, setAccepted] = React.useState(false);
  React.useEffect(() => {
    if (hydrated && sessionKey) setAccepted(readStaleAccepted(sessionKey, operatorId));
  }, [hydrated, sessionKey, operatorId]);

  if (!hydrated || suppressed || !session || accepted) return null;
  // The opener is known once the server has answered; offline only the day can tell.
  const details = register.details && register.details._id === session._id ? register.details : null;
  const reason = staleDrawerReason({ openedAt: session.openedAt, openedById: details?.openedById, operatorId });
  if (!reason) return null;

  const who = details?.openedBy || t("someone");
  const when = format.dateTime(new Date(session.openedAt), { dateStyle: "medium", timeStyle: "short" });
  const carryOn = () => {
    writeStaleAccepted(sessionKey, operatorId);
    setAccepted(true);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200">
      <div role="dialog" aria-modal="true" aria-labelledby="pos-stale-drawer-title" className="w-full max-w-md space-y-4 rounded-2xl border bg-background p-5 shadow-2xl">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-status-warning/10 text-status-warning-ink">
            <Clock className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h2 id="pos-stale-drawer-title" className="text-base font-semibold">
              {t("title")}
            </h2>
            <p className="text-sm text-muted-foreground">{reason === "earlierDay" ? t("earlierDay", { who, when }) : t("otherCashier", { who, when })}</p>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className="h-11 rounded-xl" onClick={carryOn}>
            {t("carryOn")}
          </Button>
          <Button variant="strong"
            type="button"
            className="h-11 rounded-xl"
            disabled={!canClose}
            onClick={() => {
              carryOn();
              onCountAndClose();
            }}
          >
            {t("countAndClose")}
          </Button>
        </div>
        {!canClose ? <p className="text-xs text-muted-foreground">{t("cannotClose")}</p> : null}
      </div>
    </div>
  );
}
