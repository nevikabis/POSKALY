"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { BadgeCheck } from "@/components/icons/i/badge-check";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CalendarPlus } from "@/components/icons/i/calendar-plus";
import { FileSignature } from "@/components/icons/i/file-signature";
import { Loader2 } from "@/components/icons/i/loader-2";
import { UserX } from "@/components/icons/i/user-x";
import { generateId } from "@/components/catalog/option-helpers";
import { formatDay } from "@/components/hr/employees/employee-ui";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { NewRateFields } from "@/components/hr/payroll/pay-change-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ProbationStatus } from "@/lib/hr/hr-values";
import type { EmployeePayChanges } from "@/lib/hr/pay-changes";
import type { ProbationView } from "@/lib/hr/probation";
import { PROBATION_REASON_MAX } from "@/lib/hr/probation-rules";
import { EndEmploymentDialog } from "./lifecycle-dialogs";
import { IssueLetterDialog } from "./letter-ui";

const STATUS_FALLBACK: Record<ProbationStatus, string> = {
  none: "Not on probation",
  on_probation: "On probation",
  extended: "Probation extended",
  confirmed: "Confirmed",
  failed: "Did not pass",
};

type Step = "set" | "confirm" | "extend" | null;

/**
 * On the Overview tab: probation (docs/HRM2_PLAN.md §4.10). When it ends and
 * when the reminder goes out; **Confirm** (a date; leave held meanwhile is
 * granted; the confirmation letter one press away while letters are on),
 * **Extend** (a later date and why), **Change the end date**, and **Did not
 * pass**, which opens End employment. A file from before the switch is put
 * on probation here. Deciding needs `hr.manage_employees`.
 *
 * W2-A (§4.11): while pay changes are on, "Confirm" may propose a new rate
 * from the day they are confirmed, for someone else to approve, to whoever
 * may propose pay changes.
 */
export function EmployeeProbationCard({ employeeId, permissions, features = [] }: EmployeeTabProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [view, setView] = useState<ProbationView | null>(null);
  const [step, setStep] = useState<Step>(null);
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(() => generateId());
  const [ending, setEnding] = useState(false);
  const [letter, setLetter] = useState(false);
  const lettersOn = features.includes("letters") && hasPermission(permissions, "hr.manage_letters");
  const payChangeOn = features.includes("payChanges") && hasPermission(permissions, "hr.propose_pay_change") && hasPermission(permissions, "hr.view_pay");
  const [pay, setPay] = useState<EmployeePayChanges | null>(null);
  const [newRate, setNewRate] = useState(false);
  const [rateMode, setRateMode] = useState<"amount" | "percent">("percent");
  const [rateAmount, setRateAmount] = useState<number | undefined>(undefined);
  const [ratePercent, setRatePercent] = useState<number | undefined>(undefined);
  // i18n-prefix: hr.probation.status.
  const statusLabel = (status: ProbationStatus) => tSafe(`hr.probation.status.${status}`, STATUS_FALLBACK[status]);

  const load = useCallback(async () => {
    try {
      const { probation } = await apiClient.get<{ probation: ProbationView }>(`/api/hr/employees/${employeeId}/probation`);
      setView(probation);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.probation.loadFailed", "Probation could not be loaded")));
    }
  }, [employeeId, tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!view) return null;
  const onProbation = view.status === "on_probation" || view.status === "extended";
  const canDecide = view.canManage && !view.employmentEnded;

  const open = (next: Exclude<Step, null>) => {
    setStep(next);
    setReason("");
    setRequestKey(generateId());
    setDate(next === "set" ? (view.endsOn ?? view.suggestedEnd) : next === "confirm" ? (view.endsOn ?? "") : "");
    setNewRate(false);
    setRateMode("percent");
    setRateAmount(undefined);
    setRatePercent(undefined);
    if (next === "confirm" && payChangeOn) {
      apiClient
        .get<EmployeePayChanges>(`/api/hr/employees/${employeeId}/pay-changes`)
        .then((answer) => {
          setPay(answer);
          setRateAmount(answer.current?.amount);
        })
        .catch(() => setPay(null));
    }
  };
  const rateReady = !newRate || (rateMode === "amount" ? rateAmount !== undefined && rateAmount !== pay?.current?.amount : ratePercent !== undefined && ratePercent !== 0);

  const submit = async () => {
    if (!step) return;
    setBusy(true);
    try {
      const body =
        step === "confirm"
          ? {
              action: "confirm",
              confirmedOn: date,
              version: view.version,
              payChange: newRate ? { toAmount: rateMode === "amount" ? rateAmount : null, percent: rateMode === "percent" ? ratePercent : null } : null,
            }
          : step === "extend"
            ? { action: "extend", endsOn: date, reason: reason.trim(), version: view.version }
            : { action: "set", endsOn: date, version: view.version };
      const { probation } = await apiClient.post<{ probation: ProbationView }>(`/api/hr/employees/${employeeId}/probation`, body, {
        headers: { "Idempotency-Key": `probation-${requestKey}` },
      });
      setView(probation);
      toast.success(
        step === "confirm"
          ? newRate
            ? tSafe("hr.payChanges.confirmedWithRate", "Confirmed; the new rate waits for approval")
            : tSafe("hr.probation.confirmed", "Confirmed after probation")
          : step === "extend"
            ? statusLabel("extended")
            : tSafe("hr.probation.saved", "Probation saved"),
      );
      setStep(null);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.probation.failed", "That was not saved")));
    } finally {
      setBusy(false);
    }
  };

  const description =
    view.status === "confirmed" && view.confirmedOn
      ? tSafe("hr.probation.confirmedOn", "Confirmed from {day}.", { day: formatDay(view.confirmedOn, locale) })
      : onProbation && view.endsOn
        ? tSafe("hr.probation.endsOn", "Probation ends on {day}.", { day: formatDay(view.endsOn, locale) })
        : view.status === "failed"
          ? tSafe("hr.probation.failedNote", "They did not pass probation.")
          : statusLabel("none");

  return (
    <Card data-testid="hr-probation-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClock className="h-4 w-4" />
          {tSafe("hr.features.probation.title", "Probation")}
          {view.status !== "none" ? (
            <Badge variant={view.status === "failed" ? "destructive" : view.status === "confirmed" ? "secondary" : "outline"}>{statusLabel(view.status)}</Badge>
          ) : null}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {onProbation && view.noticeFrom ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.probation.noticeOn", "Their manager hears on {day} that it is ending.", { day: formatDay(view.noticeFrom, locale) })}</p>
        ) : null}
        {view.leaveHeld ? (
          <p className="text-sm text-amber-700 dark:text-amber-400">
            {tSafe("hr.probation.leaveHeld", "Their leave is held until they are confirmed; then they get all of it from their first day.")}
          </p>
        ) : null}
        {canDecide ? (
          <div className="flex flex-wrap gap-2">
            {view.status === "none" ? (
              <Button type="button" variant="outline" onClick={() => open("set")} data-testid="hr-probation-start">
                <CalendarPlus className="me-2 h-4 w-4" />
                {tSafe("hr.probation.start", "Put on probation")}
              </Button>
            ) : null}
            {onProbation ? (
              <>
                <Button type="button" onClick={() => open("confirm")} data-testid="hr-probation-confirm">
                  <BadgeCheck className="me-2 h-4 w-4" />
                  {tSafe("common.confirm", "Confirm")}
                </Button>
                <Button type="button" variant="outline" onClick={() => open("extend")} data-testid="hr-probation-extend">
                  <CalendarPlus className="me-2 h-4 w-4" />
                  {tSafe("hr.probation.extend", "Extend")}
                </Button>
                <Button type="button" variant="outline" onClick={() => open("set")}>
                  {tSafe("hr.probation.changeEnd", "Change the end date")}
                </Button>
                <Button type="button" variant="outline" className="text-destructive" onClick={() => setEnding(true)} data-testid="hr-probation-fail">
                  <UserX className="me-2 h-4 w-4" />
                  {statusLabel("failed")}
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
        {view.status === "confirmed" && lettersOn ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setLetter(true)}>
            <FileSignature className="me-2 h-4 w-4" />
            {tSafe("hr.probation.letter", "Issue the confirmation letter")}
          </Button>
        ) : null}
      </CardContent>

      <Dialog open={step !== null} onOpenChange={(next) => (next ? null : setStep(null))}>
        <DialogContent className="sm:max-w-md" data-testid="hr-probation-dialog">
          <DialogHeader>
            <DialogTitle>
              {step === "confirm"
                ? tSafe("hr.probation.confirmTitle", "Confirm after probation")
                : step === "extend"
                  ? tSafe("hr.probation.extendTitle", "Extend probation")
                  : tSafe("hr.probation.setTitle", "Probation's end")}
            </DialogTitle>
            <DialogDescription>
              {step === "confirm"
                ? tSafe("hr.probation.confirmDescription", "From this day their employment is confirmed. Leave held during probation is granted at once.")
                : step === "extend"
                  ? tSafe("hr.probation.extendDescription", "A later end, and why. Their manager hears again before the new end.")
                  : tSafe("hr.probation.setDescription", "The last day of their probation.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="hr-probation-date" required>{step === "confirm" ? tSafe("hr.probation.confirmDate", "Confirmed from") : tSafe("hr.probation.endDate", "Probation ends on")}</Label>
              <DateField id="hr-probation-date" value={date} onChange={setDate} yearPicker />
            </div>
            {step === "confirm" && payChangeOn && pay?.current ? (
              <div className="space-y-3 rounded-md border p-3" data-testid="hr-probation-pay-change">
                <label className="flex items-start gap-2 text-sm">
                  <Checkbox checked={newRate} onCheckedChange={(checked) => setNewRate(checked === true)} disabled={busy} />
                  <span>
                    {tSafe("hr.payChanges.onConfirm", "Propose a new rate from this day")}
                    <span className="text-muted-foreground block text-xs">{tSafe("hr.payChanges.onConfirmHint", "It waits for someone else to approve it.")}</span>
                  </span>
                </label>
                {newRate ? (
                  <NewRateFields
                    current={pay.current}
                    currency={pay.currency}
                    mode={rateMode}
                    onModeChange={setRateMode}
                    amount={rateAmount}
                    onAmountChange={setRateAmount}
                    percent={ratePercent}
                    onPercentChange={setRatePercent}
                    idPrefix="hr-probation-rate"
                    disabled={busy}
                  />
                ) : null}
              </div>
            ) : null}
            {step === "extend" ? (
              <div className="space-y-1.5">
                <Label htmlFor="hr-probation-reason" required>{tSafe("hr.probation.reason", "Why")}</Label>
                <Input id="hr-probation-reason" value={reason} maxLength={PROBATION_REASON_MAX} onChange={(event) => setReason(event.target.value)} />
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setStep(null)} disabled={busy}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="button" onClick={() => void submit()} disabled={busy || !date || (step === "extend" && !reason.trim()) || (step === "confirm" && !rateReady)}>
              {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EndEmploymentDialog
        employeeId={employeeId}
        version={view.version}
        open={ending}
        onOpenChange={setEnding}
        onDone={() => window.location.reload()}
        statutory={features.includes("pf") || features.includes("gratuity")}
        defaultReason={tSafe("hr.probation.failReason", "Did not pass probation")}
        probationFailed
      />
      {lettersOn ? <IssueLetterDialog employeeId={employeeId} open={letter} onOpenChange={setLetter} kind="confirmation" /> : null}
    </Card>
  );
}
