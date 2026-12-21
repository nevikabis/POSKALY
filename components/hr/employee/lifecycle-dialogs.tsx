"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocale } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Loader2 } from "@/components/icons/i/loader-2";
import { generateId } from "@/components/catalog/option-helpers";
import { formatDay } from "@/components/hr/employees/employee-ui";
import { usePayLabels } from "@/components/hr/payroll/pay-ui";
import { useMoney } from "@/components/accounting/accounting-ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { EndStatutoryPreview } from "@/components/hr/employee/end-statutory-preview";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { AccessPlan, EmploymentEndPreview, EmploymentEndResult, RehireResult } from "@/lib/hr/employment";
import { END_NOTE_MAX, END_REASON_MAX } from "@/lib/hr/employment-rules";
import { shiftTimeText } from "@/lib/hr/roster-rules";

/**
 * The dialogs of the Employment card (docs/HRM_PLAN.md P33): "End employment"
 * in three steps (the last day and why; what it will do; what it did), and
 * "Hire again".
 */

type Translate = ReturnType<typeof usePayLabels>["tSafe"];

const ACCESS_NONE_FALLBACK: Record<string, string> = {
  no_login: "They have no login.",
  owner: "This is the owner's login: it is never stopped here.",
  self: "This is your own login: someone else stops it.",
  no_permission: "Their login stays on: stopping it takes the permission to suspend staff. Stop it on the Team page.",
  beyond_keys: "Their login stays on: they hold permissions you do not. Someone who holds them stops it on the Team page.",
  suspended: "Their login is suspended already.",
  kept: "Their login stays on, as you chose.",
};

function accessText(tSafe: Translate, plan: AccessPlan | EmploymentEndResult["access"], when: (iso: string) => string): string {
  if (plan.action === "end_at" && plan.at) return tSafe("hr.lifecycle.access.endAt", "Their login stops at {when}.", { when: when(plan.at) });
  if (plan.action === "suspend") return tSafe("hr.lifecycle.access.suspend", "Their last day has passed, so their login is suspended now.");
  const reason = "reason" in plan && plan.reason ? plan.reason : "no_login";
  return ACCESS_NONE_FALLBACK[reason]
    ? tSafe(`hr.lifecycle.access.none.${reason}`, ACCESS_NONE_FALLBACK[reason])
    : tSafe("hr.lifecycle.access.failed", "Their login could not be stopped: {reason}", { reason });
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-medium">{title}</p>
      <div className="text-muted-foreground space-y-1 text-sm">{children}</div>
    </div>
  );
}

interface EncashRow {
  leaveTypeId: string;
  on: boolean;
  days: number;
  amount: number;
}

export function EndEmploymentDialog({
  employeeId,
  version,
  open,
  onOpenChange,
  onDone,
  statutory = false,
  defaultReason,
  probationFailed = false,
}: {
  employeeId: string;
  version: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
  /** HRM2: the provident fund or gratuity is switched on, so the preview shows what is due (W1-E). */
  statutory?: boolean;
  /** HRM2 §4.10: opened from probation's "Did not pass": the reason filled in, and the probation ends failed. */
  defaultReason?: string;
  probationFailed?: boolean;
}) {
  const { tSafe } = usePayLabels();
  const money = useMoney();
  const locale = useLocale();
  const [step, setStep] = useState<"form" | "check" | "done">("form");
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [endAccess, setEndAccess] = useState(true);
  const [preview, setPreview] = useState<EmploymentEndPreview | null>(null);
  const [encash, setEncash] = useState<EncashRow[]>([]);
  const [result, setResult] = useState<EmploymentEndResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(() => generateId());

  useEffect(() => {
    if (!open) return;
    setStep("form");
    setPreview(null);
    setResult(null);
    setEndAccess(true);
    setRequestKey(generateId());
    if (defaultReason) setReason(defaultReason);
  }, [open, defaultReason]);

  const when = useMemo(() => {
    return (iso: string) => {
      try {
        return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: preview?.access.action === "end_at" ? preview.access.timeZone : undefined }).format(new Date(iso));
      } catch {
        return iso;
      }
    };
  }, [locale, preview]);

  const check = async () => {
    setBusy(true);
    try {
      const { preview: next } = await apiClient.get<{ preview: EmploymentEndPreview }>(`/api/hr/employees/${employeeId}/end`, { query: { endDate } });
      setPreview(next);
      setEncash((next.balances ?? []).map((row) => ({ leaveTypeId: row.leaveTypeId, on: false, days: row.balance, amount: Math.round(row.balance * row.dayValue * 100) / 100 })));
      setStep("check");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.lifecycle.previewFailed", "What this would do could not be worked out")));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const { result: done } = await apiClient.post<{ result: EmploymentEndResult }>(
        `/api/hr/employees/${employeeId}/end`,
        {
          endDate,
          reason: reason.trim(),
          note: note.trim() || null,
          version,
          endAccess,
          encash: encash.filter((row) => row.on && row.days > 0 && row.amount > 0).map(({ leaveTypeId, days, amount }) => ({ leaveTypeId, days, amount })),
          ...(probationFailed ? { probationFailed: true } : {}),
        },
        { headers: { "Idempotency-Key": `employment-end-${requestKey}` } },
      );
      setResult(done);
      setStep("done");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.lifecycle.endFailed", "Their employment was not ended")));
    } finally {
      setBusy(false);
    }
  };

  const balanceName = (id: string) => preview?.balances?.find((row) => row.leaveTypeId === id)?.typeName ?? "";
  const close = () => {
    onOpenChange(false);
    if (result) onDone();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="hr-end-employment-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.lifecycle.endTitle", "End employment")}</DialogTitle>
          <DialogDescription>
            {step === "done"
              ? tSafe("hr.lifecycle.doneDescription", "Their employment is ended. This is what changed.")
              : tSafe("hr.lifecycle.endDescription", "Their last working day, and why. Before anything changes you see what it will do.")}
          </DialogDescription>
        </DialogHeader>

        {step === "form" ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="hr-end-date" required>{tSafe("hr.lifecycle.lastDay", "Last working day")}</Label>
              <DateField id="hr-end-date" value={endDate} onChange={setEndDate} yearPicker />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hr-end-reason" required>{tSafe("hr.lifecycle.reason", "Reason")}</Label>
              <Input
                id="hr-end-reason"
                value={reason}
                maxLength={END_REASON_MAX}
                placeholder={tSafe("hr.lifecycle.reasonPlaceholder", "For example: resigned, contract ended, dismissed")}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hr-end-note">{tSafe("hr.lifecycle.note", "Note (optional)")}</Label>
              <Textarea id="hr-end-note" value={note} maxLength={END_NOTE_MAX} rows={3} onChange={(event) => setNote(event.target.value)} />
            </div>
          </div>
        ) : null}

        {step === "check" && preview ? (
          <div className="space-y-4" data-testid="hr-end-preview">
            {preview.problem ? (
              <p className="text-destructive flex items-start gap-2 text-sm">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {preview.problem === "before_hire"
                  ? tSafe("hr.lifecycle.problem.beforeHire", "The last day is before they started.")
                  : tSafe("hr.lifecycle.problem.alreadyLeft", "They have left already.")}
              </p>
            ) : null}

            <Section title={tSafe("hr.lifecycle.preview.shifts", "Shifts after {day}", { day: formatDay(preview.endDate, locale) })}>
              {preview.shifts.length === 0 ? (
                <p>{tSafe("hr.lifecycle.preview.noShifts", "None.")}</p>
              ) : (
                <>
                  <p>{tSafe("hr.lifecycle.preview.shiftsCancelled", "These are cancelled, and they hear of each published one:")}</p>
                  <ul className="list-inside list-disc">
                    {preview.shifts.slice(0, 8).map((shift) => (
                      <li key={shift.id}>
                        {formatDay(shift.day, locale)} · {shiftTimeText(shift, shift.timeZone)} · {shift.branchName}
                        {shift.status === "draft" ? ` (${tSafe("hr.lifecycle.preview.draft", "draft")})` : ""}
                      </li>
                    ))}
                  </ul>
                  {preview.shifts.length > 8 ? <p>{tSafe("hr.lifecycle.preview.more", "and {count} more", { count: preview.shifts.length - 8 })}</p> : null}
                </>
              )}
              {preview.openSwaps > 0 ? <p>{tSafe("hr.lifecycle.preview.swaps", "{count} open shift swaps of theirs are cancelled.", { count: preview.openSwaps })}</p> : null}
            </Section>

            <Section title={tSafe("hr.lifecycle.preview.leave", "Leave")}>
              {preview.leave.length === 0 ? <p>{tSafe("hr.lifecycle.preview.noLeave", "No leave after the last day.")}</p> : null}
              {preview.leave.map((request) => (
                <p key={request.id}>
                  {request.typeName} · {formatDay(request.fromDay, locale)} – {formatDay(request.toDay, locale)} ·{" "}
                  {request.against === "after"
                    ? tSafe("hr.lifecycle.preview.leaveCancelled", "cancelled")
                    : tSafe("hr.lifecycle.preview.leaveAcross", "runs past the last day: change it on the Leave page")}
                </p>
              ))}
            </Section>

            <Section title={tSafe("hr.lifecycle.preview.login", "Login")}>
              <p>{accessText(tSafe, preview.access, when)}</p>
              {preview.access.action !== "none" ? (
                <label htmlFor="hr-end-access" className="flex items-center gap-2 text-sm">
                  <Checkbox id="hr-end-access" checked={endAccess} onCheckedChange={(on) => setEndAccess(on === true)} />
                  {tSafe("hr.lifecycle.preview.stopLogin", "Stop their login")}
                </label>
              ) : null}
            </Section>

            {preview.advances && preview.advances.length > 0 ? (
              <Section title={tSafe("hr.lifecycle.preview.advances", "Advances still owed")}>
                {preview.advances.map((advance) => (
                  <p key={advance.id}>
                    {advance.number} · {money(advance.outstanding)}
                  </p>
                ))}
                <p>{tSafe("hr.lifecycle.preview.advancesHint", "Their final pay run takes back what it can; the rest is repaid in cash or written off on Payroll → Advances.")}</p>
              </Section>
            ) : null}

            {preview.balances ? (
              <Section title={tSafe("hr.lifecycle.preview.balances", "Leave left")}>
                {preview.balances.length === 0 ? <p>{tSafe("hr.lifecycle.preview.noBalance", "No leave left to pay out.")}</p> : null}
                {preview.canEncash && preview.balances.length > 0 ? (
                  <p>{tSafe("hr.lifecycle.preview.encashHint", "Tick a type to pay its days out: a line on their next pay run.")}</p>
                ) : null}
                {encash.map((row, index) => {
                  const balance = preview.balances!.find((entry) => entry.leaveTypeId === row.leaveTypeId)!;
                  const set = (patch: Partial<EncashRow>) => setEncash((rows) => rows.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));
                  return (
                    <div key={row.leaveTypeId} className="flex flex-wrap items-center gap-2 text-foreground">
                      {preview.canEncash ? (
                        <Checkbox id={`hr-encash-${row.leaveTypeId}`} checked={row.on} onCheckedChange={(on) => set({ on: on === true })} />
                      ) : null}
                      <label htmlFor={`hr-encash-${row.leaveTypeId}`} className="min-w-32 text-sm">
                        {balance.typeName} · {tSafe("hr.lifecycle.preview.daysLeft", "{days} days left", { days: balance.balance })}
                      </label>
                      {preview.canEncash && row.on ? (
                        <>
                          <NumberInput
                            aria-label={tSafe("hr.lifecycle.preview.encashDays", "Days to pay out")}
                            className="w-20 tabular-nums"
                            min={0.5}
                            max={balance.balance}
                            step={0.5}
                            value={row.days}
                            whenEmpty="keep"
                            onValueChange={(days) => {
                              if (days !== undefined) set({ days, amount: Math.round(days * balance.dayValue * 100) / 100 });
                            }}
                          />
                          <NumberInput
                            aria-label={tSafe("hr.lifecycle.preview.encashAmount", "Amount")}
                            className="w-32 tabular-nums"
                            min={0}
                            max={1_000_000_000}
                            step={0.01}
                            value={row.amount}
                            whenEmpty="keep"
                            onValueChange={(amount) => {
                              if (amount !== undefined) set({ amount });
                            }}
                          />
                        </>
                      ) : null}
                    </div>
                  );
                })}
              </Section>
            ) : null}

            {preview.paidThrough || preview.laterTimeEntries > 0 ? (
              <Section title={tSafe("hr.lifecycle.preview.lookAt", "Look at")}>
                {preview.paidThrough ? (
                  <p>
                    {tSafe("hr.lifecycle.preview.paidThrough", "An approved pay run already paid them up to {day}: take the extra back by hand on their final pay run.", {
                      day: formatDay(preview.paidThrough, locale),
                    })}
                  </p>
                ) : null}
                {preview.laterTimeEntries > 0 ? (
                  <p>{tSafe("hr.lifecycle.preview.laterTime", "{count} clock entries are after the last day; they stay, for you to fix on the timesheet.", { count: preview.laterTimeEntries })}</p>
                ) : null}
              </Section>
            ) : null}

            <Section title={tSafe("hr.lifecycle.preview.finalPay", "Final pay")}>
              <p>{tSafe("hr.lifecycle.preview.finalPayHint", "Their next pay run pays them up to the last day only, as a share of the period.")}</p>
              {preview.offboardingSteps > 0 ? (
                <p>{tSafe("hr.lifecycle.preview.checklist", "The leaving checklist ({count} steps) is added to their file.", { count: preview.offboardingSteps })}</p>
              ) : null}
            </Section>
            {statutory ? <EndStatutoryPreview employeeId={employeeId} endDate={preview.endDate} /> : null}
          </div>
        ) : null}

        {step === "done" && result ? (
          <div className="space-y-2 text-sm" data-testid="hr-end-result">
            <p>
              {result.status === "ended"
                ? tSafe("hr.lifecycle.result.left", "They have left (last day {day}).", { day: formatDay(result.endDate, locale) })
                : tSafe("hr.lifecycle.result.leaving", "They are leaving: their last day is {day}.", { day: formatDay(result.endDate, locale) })}
            </p>
            <p>
              {tSafe("hr.lifecycle.result.shifts", "Shifts cancelled: {count}. Drafts removed: {drafts}. Swaps cancelled: {swaps}.", {
                count: result.shiftsCancelled,
                drafts: result.draftsDeleted,
                swaps: result.swapsCancelled,
              })}
            </p>
            <p>{tSafe("hr.lifecycle.result.leave", "Leave requests cancelled: {count}.", { count: result.leaveCancelled })}</p>
            {result.leaveLeft.length + result.leaveAcross > 0 ? (
              <p className="text-amber-700 dark:text-amber-400">
                {tSafe("hr.lifecycle.result.leaveLeft", "{count} leave requests were left as they are: change them on the Leave page.", { count: result.leaveLeft.length + result.leaveAcross })}
              </p>
            ) : null}
            {result.encashed.map((entry) => (
              <p key={entry.oneOffId}>
                {tSafe("hr.lifecycle.result.encashed", "{days} days of {type} go on their next pay run.", { days: entry.days, type: balanceName(entry.leaveTypeId) })}
              </p>
            ))}
            <p>{accessText(tSafe, result.access, when)}</p>
          </div>
        ) : null}

        <DialogFooter>
          {step === "form" ? (
            <>
              <Button type="button" variant="outline" onClick={close}>
                {tSafe("common.cancel", "Cancel")}
              </Button>
              <Button type="button" disabled={busy || !endDate || !reason.trim()} onClick={() => void check()} data-testid="hr-end-next">
                {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                {tSafe("hr.lifecycle.next", "Next")}
              </Button>
            </>
          ) : null}
          {step === "check" ? (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={() => setStep("form")}>
                {tSafe("hr.lifecycle.back", "Back")}
              </Button>
              <Button type="button" variant="destructive" disabled={busy || Boolean(preview?.problem)} onClick={() => void submit()} data-testid="hr-end-confirm">
                {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                {tSafe("hr.lifecycle.endConfirm", "End employment")}
              </Button>
            </>
          ) : null}
          {step === "done" ? (
            <Button type="button" onClick={close}>
              {tSafe("hr.lifecycle.close", "Close")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RehireDialog({
  employeeId,
  version,
  left,
  endDate,
  open,
  onOpenChange,
  onDone,
}: {
  employeeId: string;
  version: number;
  /** They have left already (a new first day is needed), or are still serving their notice. */
  left: boolean;
  endDate: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const { tSafe } = usePayLabels();
  const locale = useLocale();
  const [hireDate, setHireDate] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(() => generateId());

  useEffect(() => {
    if (open) setRequestKey(generateId());
  }, [open]);

  const submit = async () => {
    setBusy(true);
    try {
      const { result } = await apiClient.post<{ result: RehireResult }>(
        `/api/hr/employees/${employeeId}/rehire`,
        { ...(left ? { hireDate } : {}), note: note.trim() || null, version },
        { headers: { "Idempotency-Key": `employment-rehire-${requestKey}` } },
      );
      toast.success(
        left ? tSafe("hr.lifecycle.rehired", "Hired again from {day}", { day: formatDay(result.hireDate, locale) }) : tSafe("hr.lifecycle.withdrawn", "They are no longer leaving"),
      );
      if (result.loginSuspended) toast.info(tSafe("hr.lifecycle.loginSuspended", "Their login is still suspended: reactivate it on the Team page."));
      if (result.access === "kept") toast.info(tSafe("hr.lifecycle.accessKept", "Their login still has an end date: remove it on the Team page."));
      onOpenChange(false);
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.lifecycle.rehireFailed", "That did not work")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="hr-rehire-dialog">
        <DialogHeader>
          <DialogTitle>{left ? tSafe("hr.lifecycle.rehireTitle", "Hire again") : tSafe("hr.lifecycle.withdrawTitle", "Keep them on")}</DialogTitle>
          <DialogDescription>
            {left
              ? tSafe("hr.lifecycle.rehireDescription", "They left on {day}. Their history stays; they start again on a new first day.", { day: formatDay(endDate, locale) })
              : tSafe("hr.lifecycle.withdrawDescription", "Their last day ({day}) is taken off. Shifts and leave already cancelled stay cancelled.", { day: formatDay(endDate, locale) })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {left ? (
            <div className="space-y-1.5">
              <Label htmlFor="hr-rehire-date" required>{tSafe("hr.lifecycle.newFirstDay", "New first day")}</Label>
              <DateField id="hr-rehire-date" value={hireDate} onChange={setHireDate} yearPicker />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="hr-rehire-note">{tSafe("hr.lifecycle.note", "Note (optional)")}</Label>
            <Textarea id="hr-rehire-note" value={note} maxLength={END_NOTE_MAX} rows={2} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={busy || (left && !hireDate)} onClick={() => void submit()} data-testid="hr-rehire-confirm">
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {left ? tSafe("hr.lifecycle.rehireTitle", "Hire again") : tSafe("hr.lifecycle.withdrawTitle", "Keep them on")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
