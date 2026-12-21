"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { Check } from "@/components/icons/i/check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { X } from "@/components/icons/i/x";
import { generateId } from "@/components/catalog/option-helpers";
import { formatDay } from "@/components/hr/employees/employee-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ShiftSwapKind, ShiftSwapStatus } from "@/lib/hr/hr-values";
import { shiftTimeText } from "@/lib/hr/roster-rules";
import type { SwapShift, SwapView } from "@/lib/hr/shift-swaps";

/**
 * Shift swaps on the roster (docs/HRM_PLAN.md P19): a branch's swaps the
 * colleague has answered or is still to answer, and those decided lately.
 * With `hr.manage_roster` an accepted swap is approved (the shifts change
 * hands at once) or refused. My work's Shift swaps tab shares the words.
 */

// i18n-prefix: hr.swaps.status.
const STATUS_FALLBACK: Record<ShiftSwapStatus, string> = {
  pending: "Waiting for the colleague",
  accepted: "Waiting for a manager",
  approved: "Approved",
  rejected: "Refused",
  cancelled: "Cancelled",
};
const STATUS_CLASS: Record<ShiftSwapStatus, string> = {
  pending: "border-transparent bg-status-warning-soft text-status-warning-ink",
  accepted: "border-transparent bg-status-info-soft text-status-info-ink",
  approved: "border-transparent bg-status-success-soft text-status-success-ink",
  rejected: "border-transparent bg-muted text-muted-foreground",
  cancelled: "border-transparent bg-muted text-muted-foreground",
};
// i18n-prefix: hr.swaps.kind.
const KIND_FALLBACK: Record<ShiftSwapKind, string> = { give_away: "Hand over", swap: "Trade" };

/** The swap screens' words: a status, a kind, a shift. */
export function useSwapLabels() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const status = (value: ShiftSwapStatus) => tSafe(`hr.swaps.status.${value}`, STATUS_FALLBACK[value]);
  const kind = (value: ShiftSwapKind) => tSafe(`hr.swaps.kind.${value}`, KIND_FALLBACK[value]);
  const shift = (value: SwapShift) => `${formatDay(value.day, locale)} · ${shiftTimeText(value, value.timeZone)} · ${value.branchName}`;
  return { tSafe, status, kind, shift };
}

export function SwapStatusBadge({ status }: { status: ShiftSwapStatus }) {
  const labels = useSwapLabels();
  return (
    <Badge variant="outline" className={STATUS_CLASS[status]}>
      {labels.status(status)}
    </Badge>
  );
}

/** What a swap is, in a sentence: who gives which shift to whom (and takes which back). */
export function SwapSummary({ swap }: { swap: SwapView }): ReactNode {
  const labels = useSwapLabels();
  return (
    <div className="space-y-0.5 text-sm">
      <p>
        <span className="font-medium">{swap.from.name}</span> → <span className="font-medium">{swap.to?.name ?? "—"}</span> · {labels.kind(swap.kind)}
      </p>
      <p className="text-muted-foreground">{labels.shift(swap.shift)}</p>
      {swap.toShift ? (
        <p className="text-muted-foreground">
          {labels.tSafe("hr.swaps.inReturn", "In return: {shift}", { shift: labels.shift(swap.toShift) })}
        </p>
      ) : null}
      {swap.note ? <p className="text-muted-foreground italic">{swap.note}</p> : null}
    </div>
  );
}

export function SwapRequests({ locationId, onChanged }: { locationId: string; onChanged: () => void }): ReactNode {
  const labels = useSwapLabels();
  const { tSafe } = labels;
  const [swaps, setSwaps] = useState<SwapView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = await apiClient.get<{ swaps: SwapView[] }>("/api/hr/swaps", { query: { locationId } });
      setSwaps(answer.swaps);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.swaps.loadFailed", "The shift swaps could not be loaded")));
    }
  }, [locationId, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (swap: SwapView, decision: "approve" | "reject") => {
    setBusy(`${swap.id}-${decision}`);
    try {
      await apiClient.post(`/api/hr/swaps/${swap.id}/${decision}`, {}, { headers: { "Idempotency-Key": `swap-${decision}-${generateId()}` } });
      toast.success(decision === "approve" ? tSafe("hr.swaps.approved", "Approved: the roster is changed") : tSafe("hr.swaps.rejected", "Refused"));
      await load();
      if (decision === "approve") onChanged();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.swaps.decideFailed", "The swap was not decided")));
      await load();
    } finally {
      setBusy(null);
    }
  };

  if (!swaps || swaps.length === 0) return null;
  const open = swaps.filter((swap) => swap.status === "pending" || swap.status === "accepted");
  const decided = swaps.filter((swap) => swap.status !== "pending" && swap.status !== "accepted");

  return (
    <section className="space-y-3 rounded-md border p-4" data-testid="roster-swap-requests">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <ArrowLeftRight className="h-4 w-4" />
        {tSafe("hr.swaps.title", "Shift swaps")}
        {open.length > 0 ? <Badge variant="secondary">{open.length}</Badge> : null}
      </h3>
      {open.length === 0 ? <p className="text-muted-foreground text-sm">{tSafe("hr.swaps.noneOpen", "No swap is waiting.")}</p> : null}
      <ul className="divide-y">
        {[...open, ...decided].map((swap) => (
          <li key={swap.id} className="flex flex-wrap items-start justify-between gap-3 py-2" data-testid={`roster-swap-${swap.id}`}>
            <SwapSummary swap={swap} />
            <div className="flex items-center gap-2">
              <SwapStatusBadge status={swap.status} />
              {swap.can.approve ? (
                <Button type="button" size="sm" disabled={busy !== null} onClick={() => void decide(swap, "approve")}>
                  {busy === `${swap.id}-approve` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Check className="me-2 h-4 w-4" />}
                  {tSafe("hr.swaps.approve", "Approve")}
                </Button>
              ) : null}
              {swap.can.reject ? (
                <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void decide(swap, "reject")}>
                  {busy === `${swap.id}-reject` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <X className="me-2 h-4 w-4" />}
                  {tSafe("hr.swaps.reject", "Refuse")}
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
