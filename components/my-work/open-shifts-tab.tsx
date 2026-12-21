"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Hand } from "@/components/icons/i/hand";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import { useLocale } from "next-intl";
import { generateId } from "@/components/catalog/option-helpers";
import { formatDay } from "@/components/hr/employees/employee-ui";
import { OpenShiftStatusBadge, useOpenShiftText } from "@/components/hr/roster/open-shifts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import { isMissingHrFile, MyWorkLoadError } from "./load-error";
import type { MyOpenShift, MyOpenShifts } from "@/lib/hr/open-shifts";
import type { OpenShiftIneligible } from "@/lib/hr/open-shifts-rules";
import { shiftTimeText } from "@/lib/hr/roster-rules";

/**
 * My work → Open shifts (docs/HRM2_PLAN.md §4.16, Q30): the shifts with
 * nobody on them posted at the person's branches. "I'll take it" asks for
 * one; with "who gets it" on first it is theirs at once, otherwise a manager
 * picks. Where they cannot take one, the reason is said.
 */
export function MyOpenShiftsTab(): ReactNode {
  const text = useOpenShiftText();
  const { tSafe } = text;
  const locale = useLocale();
  const [data, setData] = useState<MyOpenShifts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noFile, setNoFile] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<MyOpenShifts>("/api/my-work/open-shifts"));
      setError(null);
    } catch (failure) {
      setNoFile(isMissingHrFile(failure));
      setError(describeApiError(failure, tSafe("myWork.openShifts.loadFailed", "The open shifts could not be loaded")));
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (entry: MyOpenShift, action: "claim" | "withdraw") => {
    setBusy(`${entry.id}-${action}`);
    try {
      const answer = await apiClient.post<{ openShift: MyOpenShift | null }>(`/api/my-work/open-shifts/${entry.id}/${action}`, {}, {
        headers: { "Idempotency-Key": `open-shift-${action}-${generateId()}` },
      });
      if (action === "withdraw") toast.success(tSafe("myWork.openShifts.withdrawn", "Taken back"));
      else if (answer.openShift?.claim === "assigned") toast.success(tSafe("myWork.openShifts.given", "It is yours: the shift is on your roster"));
      else toast.success(tSafe("myWork.openShifts.asked", "Asked: a manager picks who gets it"));
      await load();
    } catch (failure) {
      const reason = failure instanceof ApiClientError ? (failure.details?.reason as OpenShiftIneligible | undefined) : undefined;
      toast.error(reason ? text.reason(reason) : describeApiError(failure, tSafe("myWork.openShifts.failed", "That did not work")));
      await load();
    } finally {
      setBusy(null);
    }
  };

  if (error && !data) return <MyWorkLoadError message={error} noFile={noFile} />;
  if (!data) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="my-work-open-shifts">
      <p className="text-muted-foreground text-sm">
        {data.assign === "first"
          ? tSafe("myWork.openShifts.firstNote", "The first one who asks and may take it gets it.")
          : tSafe("myWork.openShifts.managerNote", "Ask for the ones you would take; a manager picks who gets each.")}
      </p>
      {data.openShifts.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("myWork.openShifts.empty", "No open shift right now.")}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {data.openShifts.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-start justify-between gap-3 p-3" data-testid={`my-open-shift-${entry.id}`}>
              <div className="space-y-0.5 text-sm">
                <p className="font-medium">{`${formatDay(entry.day, locale)} · ${shiftTimeText(entry, entry.timeZone)} · ${entry.branchName}`}</p>
                {entry.label ? <p>{entry.label}</p> : null}
                {entry.note ? <p className="text-muted-foreground italic">{entry.note}</p> : null}
                <p className="text-muted-foreground text-xs">{tSafe("hr.openShifts.places", "{left} of {needed} places free", { left: entry.left, needed: entry.needed })}</p>
                {entry.ineligible && entry.claim !== "assigned" ? <p className="text-xs text-amber-700 dark:text-amber-400">{text.reason(entry.ineligible)}</p> : null}
              </div>
              <div className="flex items-center gap-2">
                {entry.claim ? <Badge variant="outline">{text.claim(entry.claim)}</Badge> : <OpenShiftStatusBadge status={entry.status} />}
                {entry.can.ask ? (
                  <Button type="button" size="sm" disabled={busy !== null} onClick={() => void act(entry, "claim")} data-testid="open-shift-claim">
                    {busy === `${entry.id}-claim` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Hand className="me-2 h-4 w-4" />}
                    {tSafe("myWork.openShifts.take", "I'll take it")}
                  </Button>
                ) : null}
                {entry.can.withdraw ? (
                  <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => void act(entry, "withdraw")}>
                    {busy === `${entry.id}-withdraw` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Undo2 className="me-2 h-4 w-4" />}
                    {tSafe("myWork.openShifts.withdraw", "Take back")}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
