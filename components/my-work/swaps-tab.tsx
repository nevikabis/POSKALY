"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { Check } from "@/components/icons/i/check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { X } from "@/components/icons/i/x";
import { generateId } from "@/components/catalog/option-helpers";
import { SwapStatusBadge, SwapSummary, useSwapLabels } from "@/components/hr/roster/swap-requests";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { isMissingHrFile, MyWorkLoadError } from "./load-error";
import type { ShiftSwapKind } from "@/lib/hr/hr-values";
import type { MySwaps, SwapColleague, SwapShift, SwapView } from "@/lib/hr/shift-swaps";

/**
 * My work → Shift swaps (docs/HRM_PLAN.md P19, P32): offer one of your shifts
 * still to come to a colleague, or trade it for one of theirs; answer what a
 * colleague asks of you; take back what you asked. A manager approves on the
 * roster, and then the shifts change hands.
 */
export function MySwapsTab(): ReactNode {
  const labels = useSwapLabels();
  const { tSafe } = labels;
  const [data, setData] = useState<MySwaps | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noFile, setNoFile] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [shiftId, setShiftId] = useState("");
  const [options, setOptions] = useState<{ shift: SwapShift; colleagues: SwapColleague[] } | null>(null);
  const [kind, setKind] = useState<ShiftSwapKind>("give_away");
  const [colleagueId, setColleagueId] = useState("");
  const [theirShiftId, setTheirShiftId] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<MySwaps>("/api/my-work/swaps"));
      setError(null);
    } catch (failure) {
      setNoFile(isMissingHrFile(failure));
      setError(describeApiError(failure, tSafe("hr.swaps.loadFailed", "The shift swaps could not be loaded")));
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const pickShift = async (id: string) => {
    setShiftId(id);
    setOptions(null);
    setColleagueId("");
    setTheirShiftId("");
    if (!id) return;
    try {
      setOptions(await apiClient.get<{ shift: SwapShift; colleagues: SwapColleague[] }>("/api/my-work/swaps/options", { query: { shiftId: id } }));
    } catch (failure) {
      toast.error(describeApiError(failure, tSafe("hr.swaps.loadFailed", "The shift swaps could not be loaded")));
    }
  };

  const ask = async () => {
    setBusy("ask");
    try {
      await apiClient.post(
        "/api/my-work/swaps",
        { shiftId, kind, toEmployeeId: colleagueId, toShiftId: kind === "swap" ? theirShiftId : null, note: note.trim() || null },
        { headers: { "Idempotency-Key": `swap-request-${generateId()}` } },
      );
      toast.success(tSafe("hr.swaps.asked", "Asked: your colleague answers from their My work"));
      setShiftId("");
      setOptions(null);
      setColleagueId("");
      setTheirShiftId("");
      setNote("");
      await load();
    } catch (failure) {
      toast.error(describeApiError(failure, tSafe("hr.swaps.askFailed", "The swap was not asked for")));
    } finally {
      setBusy(null);
    }
  };

  const answer = async (swap: SwapView, action: "accept" | "decline" | "cancel") => {
    setBusy(`${swap.id}-${action}`);
    try {
      await apiClient.post(`/api/my-work/swaps/${swap.id}/${action}`, {}, { headers: { "Idempotency-Key": `swap-${action}-${generateId()}` } });
      toast.success(
        action === "accept"
          ? tSafe("hr.swaps.accepted", "Accepted: a manager approves it next")
          : action === "decline"
            ? tSafe("hr.swaps.declined", "Declined")
            : tSafe("hr.swaps.cancelled", "Taken back"),
      );
      await load();
    } catch (failure) {
      toast.error(describeApiError(failure, tSafe("hr.swaps.decideFailed", "The swap was not decided")));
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

  const colleague = options?.colleagues.find((entry) => entry.employeeId === colleagueId) ?? null;
  const ready = Boolean(shiftId && colleagueId && (kind === "give_away" || theirShiftId));

  return (
    <div className="space-y-4" data-testid="my-work-swaps">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ArrowLeftRight className="h-4 w-4" />
            {tSafe("hr.swaps.askTitle", "Offer a shift")}
          </CardTitle>
          <CardDescription>{tSafe("hr.swaps.askDescription", "Hand one of your shifts to a colleague, or trade it for one of theirs. They accept, then a manager approves.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {data.shifts.length === 0 ? (
            <p className="text-muted-foreground text-sm">{tSafe("hr.swaps.noShifts", "You have no published shift still to come that you could offer.")}</p>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="swap-shift" required>{tSafe("hr.swaps.yourShift", "Your shift")}</Label>
                  <Select value={shiftId} onValueChange={(value) => void pickShift(value)}>
                    <SelectTrigger id="swap-shift">
                      <SelectValue placeholder={tSafe("hr.swaps.pickShift", "Choose a shift")} />
                    </SelectTrigger>
                    <SelectContent>
                      {data.shifts.map((shift) => (
                        <SelectItem key={shift.id} value={shift.id}>
                          {labels.shift(shift)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="swap-kind">{tSafe("hr.swaps.how", "How")}</Label>
                  <Select value={kind} onValueChange={(value) => setKind(value as ShiftSwapKind)}>
                    <SelectTrigger id="swap-kind">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="give_away">{labels.kind("give_away")}</SelectItem>
                      <SelectItem value="swap">{labels.kind("swap")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {options ? (
                options.colleagues.length === 0 ? (
                  <p className="text-muted-foreground text-sm">{tSafe("hr.swaps.noColleagues", "Nobody else with a login works at this branch. Ask your manager to move the shift.")}</p>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="swap-colleague" required>{tSafe("hr.swaps.colleague", "Colleague")}</Label>
                      <Select
                        value={colleagueId}
                        onValueChange={(value) => {
                          setColleagueId(value);
                          setTheirShiftId("");
                        }}
                      >
                        <SelectTrigger id="swap-colleague">
                          <SelectValue placeholder={tSafe("hr.swaps.pickColleague", "Choose a colleague")} />
                        </SelectTrigger>
                        <SelectContent>
                          {options.colleagues.map((entry) => (
                            <SelectItem key={entry.employeeId} value={entry.employeeId}>
                              {entry.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {kind === "swap" && colleague ? (
                      <div className="space-y-1.5">
                        <Label htmlFor="swap-their-shift" required>{tSafe("hr.swaps.theirShift", "Their shift you take")}</Label>
                        {colleague.shifts.length === 0 ? (
                          <p className="text-muted-foreground text-sm">{tSafe("hr.swaps.noTheirShifts", "They have no shift you could take.")}</p>
                        ) : (
                          <Select value={theirShiftId} onValueChange={setTheirShiftId}>
                            <SelectTrigger id="swap-their-shift">
                              <SelectValue placeholder={tSafe("hr.swaps.pickShift", "Choose a shift")} />
                            </SelectTrigger>
                            <SelectContent>
                              {colleague.shifts.map((shift) => (
                                <SelectItem key={shift.id} value={shift.id}>
                                  {labels.shift(shift)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </div>
                    ) : null}
                  </div>
                )
              ) : null}
              {shiftId ? (
                <div className="space-y-1.5">
                  <Label htmlFor="swap-note">{tSafe("hr.swaps.note", "Note (optional)")}</Label>
                  <Textarea id="swap-note" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
                </div>
              ) : null}
              <div className="flex justify-end">
                <Button type="button" disabled={!ready || busy !== null} onClick={() => void ask()} data-testid="swap-ask">
                  {busy === "ask" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                  {tSafe("hr.swaps.ask", "Ask")}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {data.swaps.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.swaps.empty", "No shift swaps yet.")}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {data.swaps.map((swap) => (
            <li key={swap.id} className="flex flex-wrap items-start justify-between gap-3 p-3" data-testid={`my-swap-${swap.id}`}>
              <div className="space-y-1">
                <p className="text-muted-foreground text-xs">
                  {swap.side === "to" ? tSafe("hr.swaps.askedOfYou", "Asked of you") : tSafe("hr.swaps.askedByYou", "You asked")}
                </p>
                <SwapSummary swap={swap} />
              </div>
              <div className="flex items-center gap-2">
                <SwapStatusBadge status={swap.status} />
                {swap.can.accept ? (
                  <Button type="button" size="sm" disabled={busy !== null} onClick={() => void answer(swap, "accept")}>
                    {busy === `${swap.id}-accept` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Check className="me-2 h-4 w-4" />}
                    {tSafe("hr.swaps.accept", "Accept")}
                  </Button>
                ) : null}
                {swap.can.decline ? (
                  <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void answer(swap, "decline")}>
                    {busy === `${swap.id}-decline` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <X className="me-2 h-4 w-4" />}
                    {tSafe("hr.swaps.decline", "Decline")}
                  </Button>
                ) : null}
                {swap.can.cancel ? (
                  <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => void answer(swap, "cancel")}>
                    {busy === `${swap.id}-cancel` ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                    {tSafe("hr.swaps.takeBack", "Take back")}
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
