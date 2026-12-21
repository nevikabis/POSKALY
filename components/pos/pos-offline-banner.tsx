"use client";

import { useFormatter, useNow, useTranslations } from "next-intl";
import { CloudOff } from "@/components/icons/i/cloud-off";
import { Loader2 } from "@/components/icons/i/loader-2";
import { LogIn } from "@/components/icons/i/log-in";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { OutboxEntry } from "@/lib/pos/offline-db";

interface POSOfflineBannerProps {
  isOffline: boolean;
  snapshotAt: string | null;
  queued: OutboxEntry[];
  isSyncing: boolean;
  /** The server said this session may no longer use the register. */
  sessionExpired?: boolean;
  onSync: () => void;
  /** Opens the list of writes the server refused, for a human to settle. */
  onReview: () => void;
}

/**
 * Tells the cashier which mode they are selling in, and what is still owed to
 * the server (main-app's pos-offline-banner). Loud when offline, still
 * present afterwards while writes remain queued, gone when online with an
 * empty queue.
 */
export function POSOfflineBanner({ isOffline, snapshotAt, queued, isSyncing, sessionExpired = false, onSync, onReview }: POSOfflineBannerProps) {
  const t = useTranslations("pos.offline");
  const format = useFormatter();
  const now = useNow({ updateInterval: 60_000 });
  const pending = queued.filter((entry) => entry.status !== "needs_review").length;
  // Drawer opens, cash events, closes and new customers are not sales: counted apart.
  const pendingSales = queued.filter((entry) => entry.status !== "needs_review" && entry.kind === "sale").length;
  const pendingOthers = pending - pendingSales;
  const needsReview = queued.filter((entry) => entry.status === "needs_review").length;

  if (!isOffline && !sessionExpired && pending === 0 && needsReview === 0) return null;

  const snapshotAge = snapshotAt && !Number.isNaN(new Date(snapshotAt).getTime()) ? format.relativeTime(new Date(snapshotAt), now) : null;

  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border px-3 py-2 text-sm",
        isOffline
          ? "border-status-warning/40 bg-status-warning/10 text-status-warning-ink"
          : sessionExpired || needsReview > 0
            ? "border-status-danger/40 bg-status-danger/10 text-status-danger-ink"
            : "border-border/60 bg-muted/60 text-foreground",
      )}
    >
      {isOffline ? (
        <>
          <CloudOff className="h-4 w-4 shrink-0" aria-hidden />
          <span className="font-medium">{t("bannerOffline")}</span>
          {snapshotAge && <span className="text-xs opacity-80">{t("bannerStockAge", { age: snapshotAge })}</span>}
        </>
      ) : sessionExpired ? (
        <>
          <LogIn className="h-4 w-4 shrink-0" aria-hidden />
          <span className="font-medium">{t("bannerSignedOut")}</span>
          <span className="text-xs opacity-80">{t("bannerSignedOutNote")}</span>
        </>
      ) : (
        <>
          <RefreshCw className="h-4 w-4 shrink-0" aria-hidden />
          <span className="font-medium">{t("bannerBackOnline")}</span>
        </>
      )}
      {pendingSales > 0 && <span className="rounded-full bg-background/70 px-2 py-0.5 text-xs font-medium">{t("waitingToSync", { count: pendingSales })}</span>}
      {pendingOthers > 0 && <span className="rounded-full bg-background/70 px-2 py-0.5 text-xs font-medium">{t("othersWaitingToSync", { count: pendingOthers })}</span>}
      {needsReview > 0 && (
        <button type="button" onClick={onReview} className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-status-danger/15 px-2 py-0.5 text-xs font-medium underline-offset-2 hover:underline">
          <TriangleAlert className="h-3 w-3" aria-hidden />
          {t("needsReview", { count: needsReview })}
        </button>
      )}
      {!isOffline && (pending > 0 || needsReview > 0) && (
        <div className="ms-auto flex items-center gap-1">
          {needsReview > 0 && (
            <Button type="button" size="sm" variant="ghost" className="h-7" onClick={onReview}>
              {t("review")}
            </Button>
          )}
          {sessionExpired ? (
            <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => window.location.reload()}>
              {t("signIn")}
            </Button>
          ) : (
            <Button type="button" size="sm" variant="ghost" className="h-7" onClick={onSync} disabled={isSyncing}>
              {isSyncing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t("syncNow")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
