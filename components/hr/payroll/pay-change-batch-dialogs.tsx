"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Send } from "@/components/icons/i/send";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import { XCircle } from "@/components/icons/i/x-circle";
import { dayToDate } from "@/components/accounting/owner-loans-shared";
import { TableFrame } from "@/components/common/table-frame";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { PayChangeBasis } from "@/lib/hr/hr-values";
import type { PayChangeBatchCreated, PayChangeBatchDecided, PayChangeBatchView } from "@/lib/hr/pay-changes";
import { PAY_CHANGE_LIMITS } from "@/lib/hr/pay-changes-rules";
import { PayChangeStatusBadge, usePayChangeLabels } from "./pay-change-ui";

const EVERY = "all";

// i18n-prefix: hr.payChanges.skipped.
const SKIP_FALLBACK: Record<PayChangeBatchCreated["skipped"][number]["reason"], string> = {
  no_rate: "no rate on that day",
  same_amount: "no change",
  before_hire: "not joined yet",
  after_end: "leaving before that day",
  later_rate: "a later rate is already set",
  waiting: "a pay change already waits",
  ended: "employment ended",
  already_proposed: "already proposed from this round",
};

/**
 * "New batch" (docs/HRM2_PLAN.md §4.11): a raise for many, by a percent or an
 * amount added, from a day on, for everyone or a branch or a department. It
 * opens as a draft whose lines may be changed before it is submitted.
 *
 * With `round` (HR → Performance, a closed appraisal round): only the name,
 * the day and why; each person's raise is their band's percent.
 */
export function NewPayChangeBatchDialog({
  open,
  onOpenChange,
  onCreated,
  today,
  round,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (created: PayChangeBatchCreated) => void;
  today: string;
  round?: { id: string; name: string };
}): ReactNode {
  const { tSafe } = usePayChangeLabels();
  const roundName = round?.name;
  const requestKey = useRequestKey("pay-change-batch");
  const [name, setName] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [basis, setBasis] = useState<PayChangeBasis>("percent");
  const [value, setValue] = useState<number | undefined>(undefined);
  const [reason, setReason] = useState("");
  const [locationId, setLocationId] = useState(EVERY);
  const [departmentId, setDepartmentId] = useState(EVERY);
  const [locations, setLocations] = useState<Array<{ id: string; name: string }>>([]);
  const [departments, setDepartments] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(roundName?.slice(0, PAY_CHANGE_LIMITS.batchName) ?? "");
    setEffectiveFrom(today);
    setBasis("percent");
    setValue(undefined);
    setReason("");
    setLocationId(EVERY);
    setDepartmentId(EVERY);
    requestKey.reset();
    if (roundName !== undefined) return;
    apiClient
      .get<{ locations: Array<{ id: string; name: string }> }>("/api/locations")
      .then((answer) => setLocations(answer.locations))
      .catch(() => setLocations([]));
    apiClient
      .get<{ departments: Array<{ id: string; name: string }> }>("/api/hr/departments")
      .then((answer) => setDepartments(answer.departments))
      .catch(() => setDepartments([]));
  }, [open, today, requestKey, roundName]);

  const ready = name.trim().length > 0 && Boolean(effectiveFrom) && (round !== undefined || (value !== undefined && value !== 0));
  const send = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      const created = await apiClient.post<PayChangeBatchCreated>(
        "/api/hr/pay-changes/batches",
        round
          ? { name: name.trim(), effectiveFrom, basis: "percent", value: 0, reason: reason.trim() || null, appraisalCycleId: round.id }
          : {
              name: name.trim(),
              effectiveFrom,
              basis,
              value,
              reason: reason.trim() || null,
              locationId: locationId === EVERY ? null : locationId,
              departmentId: departmentId === EVERY ? null : departmentId,
            },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      onCreated(created);
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="pay-change-batch-new">
        <DialogHeader>
          <DialogTitle>{round ? tSafe("hr.payChanges.batch.fromRoundTitle", "Pay changes from {round}", { round: round.name }) : tSafe("hr.payChanges.batch.newTitle", "New pay change batch")}</DialogTitle>
          <DialogDescription>
            {round
              ? tSafe("hr.payChanges.batch.fromRoundDescription", "Everyone whose appraisal in this round was shared gets the raise their score's band suggests, on the rate they have that day. You can change each line before it is sent for approval.")
              : tSafe("hr.payChanges.batch.newDescription", "Everyone chosen gets the same raise on the rate they have that day. You can change each line before it is sent for approval.")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="batch-name" required>{tSafe("common.name", "Name")}</Label>
            <Input id="batch-name" value={name} maxLength={PAY_CHANGE_LIMITS.batchName} disabled={busy} onChange={(event) => setName(event.target.value)} placeholder={tSafe("hr.payChanges.batch.namePlaceholder", "Yearly raise 2027")} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="batch-from" required>{tSafe("hr.pay.from", "From")}</Label>
            <DateField id="batch-from" value={effectiveFrom} onChange={setEffectiveFrom} disabled={busy} endMonth={dayToDate(`${Number(today.slice(0, 4)) + 5}${today.slice(4)}`)} yearPicker />
          </div>
          {round ? null : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="batch-basis">{tSafe("hr.payChanges.batch.basis", "Raise by")}</Label>
                <Select value={basis} onValueChange={(next) => setBasis(next as PayChangeBasis)} disabled={busy}>
                  <SelectTrigger id="batch-basis">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="percent">{tSafe("hr.payChanges.batch.basisPercent", "A percent of each rate")}</SelectItem>
                    <SelectItem value="fixed">{tSafe("hr.payChanges.batch.basisFixed", "An amount added to each rate")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="batch-value" required>{basis === "percent" ? tSafe("hr.payChanges.percent", "Change in percent") : tSafe("hr.payChanges.batch.amount", "Amount added")}</Label>
                <NumberInput id="batch-value" inputMode="decimal" value={value} step={0.01} whenEmpty="keep" disabled={busy} onValueChange={setValue} />
                <p className="text-muted-foreground text-xs">{tSafe("hr.payChanges.percentHint", "A cut is below zero.")}</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="batch-location">{tSafe("hr.payRuns.branch", "Branch")}</Label>
                <Select value={locationId} onValueChange={setLocationId} disabled={busy}>
                  <SelectTrigger id="batch-location">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={EVERY}>{tSafe("hr.payRuns.everyBranch", "Every branch")}</SelectItem>
                    {locations.map((location) => (
                      <SelectItem key={location.id} value={location.id}>
                        {location.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="batch-department">{tSafe("hr.employees.fields.department", "Department")}</Label>
                <Select value={departmentId} onValueChange={setDepartmentId} disabled={busy}>
                  <SelectTrigger id="batch-department">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={EVERY}>{tSafe("hr.payChanges.batch.everyDepartment", "Every department")}</SelectItem>
                    {departments.map((department) => (
                      <SelectItem key={department.id} value={department.id}>
                        {department.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="batch-reason">{tSafe("hr.advances.reason", "Why")}</Label>
            <Textarea id="batch-reason" rows={2} maxLength={PAY_CHANGE_LIMITS.reason} value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void send()} disabled={busy || !ready} data-testid="pay-change-batch-create">
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.payChanges.batch.create", "Make the draft")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * One batch: its lines and where each stands. A draft's lines are changed
 * or taken out, then it is submitted or thrown away; a batch waiting is
 * approved or refused line by line by whoever approves pay changes.
 */
export function PayChangeBatchDialog({
  batchId,
  skipped,
  canPropose,
  canApprove,
  onOpenChange,
  onChanged,
}: {
  batchId: string | null;
  skipped?: PayChangeBatchCreated["skipped"];
  canPropose: boolean;
  canApprove: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}): ReactNode {
  const labels = usePayChangeLabels();
  const { tSafe, money } = labels;
  const requestKey = useRequestKey("pay-change-batch-action");
  const [batch, setBatch] = useState<PayChangeBatchView | null>(null);
  const [busy, setBusy] = useState(false);
  const [edits, setEdits] = useState<Record<string, number | undefined>>({});

  const load = useCallback(async () => {
    if (!batchId) return;
    try {
      const answer = await apiClient.get<{ batch: PayChangeBatchView }>(`/api/hr/pay-changes/batches/${batchId}`);
      setBatch(answer.batch);
      setEdits({});
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.payChanges.loadFailed", "The pay changes could not be loaded")));
    }
  }, [batchId, tSafe]);

  useEffect(() => {
    setBatch(null);
    void load();
  }, [load]);

  const act = async (send: (key: string) => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      const answer = await send(requestKey.current());
      requestKey.settle();
      const decided = answer as Partial<PayChangeBatchDecided> | undefined;
      if (decided?.failed?.length) toast.error(decided.failed.map((line) => `${line.name}: ${line.message}`).join("\n"));
      else toast.success(done);
      onChanged();
      await load();
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setBusy(false);
    }
  };

  const line = (changeId: string, body: { toAmount?: number; remove?: boolean }) =>
    act((key) => apiClient.patch(`/api/hr/pay-changes/batches/${batchId}/lines/${changeId}`, body, { headers: { "Idempotency-Key": key } }), tSafe("common.saved", "Saved"));

  const draft = batch?.status === "draft";
  const waiting = (batch?.counts.pending ?? 0) > 0;

  return (
    <Dialog open={batchId !== null} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-testid="pay-change-batch">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {batch?.name ?? tSafe("hr.payChanges.batch.title", "Pay change batch")}
            {batch ? <PayChangeStatusBadge status={batch.status} /> : null}
          </DialogTitle>
          <DialogDescription>
            {batch
              ? tSafe("hr.payChanges.batch.summary", "{rule} from {day}, {count, plural, one {# person} other {# people}}.", {
                  rule: batch.basis === "percent" ? labels.percent(batch.value) : `+${money(batch.value)}`,
                  day: batch.effectiveFrom,
                  count: batch.changes.length,
                })
              : ""}
          </DialogDescription>
        </DialogHeader>
        {!batch ? (
          <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        ) : (
          <div className="space-y-3">
            {skipped && skipped.length > 0 ? (
              <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" data-testid="pay-change-batch-skipped">
                <p className="font-medium">{tSafe("hr.payChanges.batch.skippedTitle", "Left out ({count})", { count: skipped.length })}</p>
                <ul className="mt-1 list-inside list-disc">
                  {skipped.map((person) => (
                    <li key={person.employeeId}>
                      {person.name} ({person.code}): {tSafe(`hr.payChanges.skipped.${person.reason}`, SKIP_FALLBACK[person.reason])}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <TableFrame>
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("hr.advances.employee", "Employee")}</TableHead>
                  <TableHead className="text-right">{tSafe("hr.pay.currentRate", "Rate now")}</TableHead>
                  <TableHead className="text-right">{tSafe("hr.payChanges.newRate", "New rate")}</TableHead>
                  <TableHead className="hidden md:table-cell">{tSafe("hr.variablePay.state", "State")}</TableHead>
                  <TableHead className="w-[1%]">
                    <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {batch.changes.map((change) => {
                  const edited = edits[change.id];
                  return (
                    <TableRow key={change.id} data-testid={`pay-change-batch-line-${change.employee.code}`}>
                      <TableCell className="whitespace-normal">
                        <span className="font-medium">{change.employee.name}</span>
                        <span className="text-muted-foreground block text-xs">{change.employee.code}</span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{labels.rate(change.fromAmount, change.payType)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {draft && canPropose ? (
                          <NumberInput
                            aria-label={tSafe("hr.payChanges.newRateOf", "New rate of {name}", { name: change.employee.name })}
                            className="ml-auto h-8 w-32 text-right"
                            inputMode="decimal"
                            value={edited ?? change.toAmount}
                            min={0}
                            step={0.01}
                            whenEmpty="keep"
                            disabled={busy}
                            onValueChange={(next) => setEdits((all) => ({ ...all, [change.id]: next }))}
                            onBlur={() => {
                              if (edited !== undefined && edited !== change.toAmount) void line(change.id, { toAmount: edited });
                            }}
                          />
                        ) : (
                          <span className="font-medium">{money(change.toAmount)}</span>
                        )}
                        {change.percent !== null ? <span className="text-muted-foreground block text-xs">{labels.percent(change.percent)}</span> : null}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">
                        <PayChangeStatusBadge status={change.status} />
                        {change.arrears ? <span className="text-muted-foreground block text-xs">{tSafe("hr.payChanges.arrearsNext", "Back pay {amount} on the next pay run", { amount: money(change.arrears.amount) })}</span> : null}
                      </TableCell>
                      <TableCell>
                        {draft && canPropose ? (
                          <Button variant="ghost" size="icon" disabled={busy} onClick={() => void line(change.id, { remove: true })} aria-label={tSafe("hr.payChanges.batch.remove", "Take {name} out", { name: change.employee.name })} title={tSafe("hr.payChanges.batch.remove", "Take {name} out", { name: change.employee.name })}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </TableFrame>
          </div>
        )}
        <DialogFooter className="flex-wrap gap-2">
          {draft && canPropose ? (
            <>
              <Button type="button" variant="outline" className="text-destructive" disabled={busy} onClick={() => void act((key) => apiClient.post(`/api/hr/pay-changes/batches/${batchId}/cancel`, {}, { headers: { "Idempotency-Key": key } }), tSafe("hr.payChanges.batch.thrownAway", "The draft was thrown away"))}>
                <Trash2 className="mr-1.5 h-4 w-4" />
                {tSafe("hr.payChanges.batch.throwAway", "Throw the draft away")}
              </Button>
              <Button type="button" disabled={busy || (batch?.changes.length ?? 0) === 0} onClick={() => void act((key) => apiClient.post(`/api/hr/pay-changes/batches/${batchId}/submit`, {}, { headers: { "Idempotency-Key": key } }), tSafe("hr.payChanges.batch.submitted", "Sent for approval"))} data-testid="pay-change-batch-submit">
                <Send className="mr-1.5 h-4 w-4" />
                {tSafe("hr.payChanges.batch.submit", "Send for approval")}
              </Button>
            </>
          ) : null}
          {waiting && canPropose ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => void act((key) => apiClient.post(`/api/hr/pay-changes/batches/${batchId}/cancel`, {}, { headers: { "Idempotency-Key": key } }), tSafe("hr.payChanges.withdrawn", "The pay change was withdrawn"))}>
              <Undo2 className="mr-1.5 h-4 w-4" />
              {tSafe("hr.payChanges.batch.withdraw", "Withdraw the lines still waiting")}
            </Button>
          ) : null}
          {waiting && canApprove ? (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={() => void act((key) => apiClient.post(`/api/hr/pay-changes/batches/${batchId}/decide`, { decision: "reject" }, { headers: { "Idempotency-Key": key } }), tSafe("hr.approvals.refusedToast", "Refused"))}>
                <XCircle className="mr-1.5 h-4 w-4" />
                {tSafe("hr.payChanges.batch.refuseAll", "Refuse all waiting")}
              </Button>
              <Button type="button" disabled={busy} onClick={() => void act((key) => apiClient.post(`/api/hr/pay-changes/batches/${batchId}/decide`, { decision: "approve" }, { headers: { "Idempotency-Key": key } }), tSafe("hr.payChanges.approvedToast", "Approved: the new rate is set"))} data-testid="pay-change-batch-approve">
                <CheckCircle2 className="mr-1.5 h-4 w-4" />
                {tSafe("hr.payChanges.batch.approveAll", "Approve all waiting")}
              </Button>
            </>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
