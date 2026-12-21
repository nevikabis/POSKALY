"use client";

import * as React from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RotateCw } from "@/components/icons/i/rotate-cw";
import { Trash2 } from "@/components/icons/i/trash-2";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import type { OutboxEntry } from "@/lib/pos/offline-db";

interface POSOfflineReviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Only the entries the server refused; the caller filters. */
  entries: OutboxEntry[];
  onRetry: (clientRequestId: string) => Promise<void>;
  onDiscard: (clientRequestId: string) => Promise<void>;
  formatPrice: (value: number) => string;
  /** The register an entry was taken at (its outbox scope): the list covers every register on this device. */
  registerNameFor?: (scope: string) => string | null;
}

/**
 * The way out for a write the server refused (main-app's review dialog,
 * over every outbox kind): what it was, what the server said, and two
 * honest ways to settle it — send it again once the cause is fixed, or
 * forget it once it has been recorded by hand. Discarding is confirmed with
 * the receipt number in the question: the receipt is what the customer holds.
 */
export function POSOfflineReviewDialog({ open, onOpenChange, entries, onRetry, onDiscard, formatPrice, registerNameFor }: POSOfflineReviewDialogProps) {
  const t = useTranslations("pos.offline");
  // HRM W1-B: a queued time clock event names its person and action in the clock's own words.
  const tClock = useTranslations("pos.timeClock");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const { confirm } = useConfirmation();
  const [busyId, setBusyId] = React.useState<string | null>(null);

  if (!open) return null;

  const run = async (clientRequestId: string, action: (clientRequestId: string) => Promise<void>) => {
    setBusyId(clientRequestId);
    try {
      await action(clientRequestId);
    } finally {
      setBusyId(null);
    }
  };

  const titleOf = (entry: OutboxEntry): string => {
    switch (entry.kind) {
      case "sale":
        return t("reviewReceipt", { number: entry.localReceiptNumber });
      case "session_open":
        return t("reviewSessionOpen", { amount: formatPrice(entry.openingFloat) });
      case "session_event":
        return t("reviewSessionEvent", { kind: entry.eventKind, amount: formatPrice(entry.amount) });
      case "session_close":
        return t("reviewSessionClose", { amount: formatPrice(Number(entry.counted.cash ?? 0)) });
      case "clock_event":
        return tClock("review", { name: entry.employeeName, action: tClock(`actions.${entry.action}`) });
      case "customer_create":
        return t("reviewCustomer", { name: entry.name });
    }
  };

  const discard = async (entry: OutboxEntry) => {
    const confirmed = await confirm({
      type: "danger",
      title: t("discardTitle"),
      // A sale's question names its receipt number (the title already says "Receipt …").
      description:
        entry.kind === "sale" ? t("discardDescription", { number: entry.localReceiptNumber }) : t("discardEntryDescription", { what: titleOf(entry) }),
      confirmText: t("reviewDiscard"),
      confirmVariant: "destructive",
    });
    if (!confirmed) return;
    await run(entry.clientRequestId, onDiscard);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget) onOpenChange(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("reviewLabel")} className="bg-background flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl border shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300">
        <div className="flex items-start justify-between px-5 pt-5 pb-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <TriangleAlert className="h-4 w-4 text-status-danger-ink" aria-hidden />
              {t("reviewTitle")}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("reviewDescription")}</p>
          </div>
          <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={() => onOpenChange(false)} aria-label={t("close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-5">
          {entries.length === 0 ? (
            <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{t("reviewEmpty")}</p>
          ) : (
            entries.map((entry) => {
              const queuedAt = new Date(entry.queuedAt);
              const validDate = !Number.isNaN(queuedAt.getTime());
              const busy = busyId === entry.clientRequestId;
              return (
                <div key={entry.clientRequestId} className="rounded-xl border border-border/60 bg-card p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <div className="text-sm font-semibold">{titleOf(entry)}</div>
                    {entry.kind === "sale" ? <div className="text-sm font-semibold tabular-nums">{formatPrice(entry.total)}</div> : null}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    {validDate ? (
                      <span title={format.dateTime(queuedAt, { dateStyle: "medium", timeStyle: "short" })}>{t("reviewTaken", { time: format.relativeTime(queuedAt, now) })}</span>
                    ) : null}
                    <span>{t("reviewAttempts", { count: entry.attempts })}</span>
                    {registerNameFor?.(entry.scope) ? <span>{registerNameFor(entry.scope)}</span> : null}
                  </div>
                  {entry.kind === "sale" ? (
                    <ul className="mt-2 space-y-0.5 text-sm">
                      {entry.items.map((item, index) => (
                        <li key={`${entry.clientRequestId}-${index}`} className="flex justify-between gap-3">
                          <span className="min-w-0 truncate">
                            {item.quantity} × {item.name}
                          </span>
                          <span className="shrink-0 tabular-nums text-muted-foreground">{formatPrice(item.price * item.quantity)}</span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {entry.lastError ? (
                    <p className="mt-2 rounded-lg bg-red-500/10 px-2.5 py-1.5 text-xs text-red-900 dark:text-red-200">{t("reviewServerSaid", { message: entry.lastError })}</p>
                  ) : null}
                  <div className="mt-3 flex items-center justify-end gap-2">
                    <Button type="button" size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => void discard(entry)}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                      {t("reviewDiscard")}
                    </Button>
                    <Button variant="strong" type="button" size="sm" className="h-8" disabled={busy} onClick={() => void run(entry.clientRequestId, onRetry)}>
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <RotateCw className="h-3.5 w-3.5" aria-hidden />}
                      {t("reviewSendAgain")}
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
