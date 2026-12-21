"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { DateField } from "@/components/ui/date-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import { APPRAISAL_CRITERIA_MAX, CRITERION_NAME_MAX, criteriaProblem, weightTotal } from "@/lib/hr/appraisal-rules";
import type { AppraisalCycleView, AppraisalFormOptions, AppraisalFormView, AppraisalView } from "@/lib/hr/appraisals";
import type { AppraisalCriterion, HrAppliesTo } from "@/lib/hr/hr-values";
import type { GroupOptions } from "@/lib/hr/hr-groups";
import { TRAINING_MONTHS_MAX } from "@/lib/hr/training-rules";
import type { TrainingView } from "@/lib/hr/trainings";
import { AppraisalList, CYCLE_STATUS_BADGE, GroupFields, usePerformanceText } from "./appraisal-ui";
import { Badge } from "@/components/ui/badge";

/**
 * HR → Performance's dialogs (docs/HRM2_PLAN.md §4.13, §4.14): an appraisal
 * form (criteria and weights adding up to 100), a round (its form, period,
 * due day, own review and group), a round's appraisals with open, close,
 * remove and (closed) propose pay changes, and a training (months, who must
 * have it).
 */

function Shell({ open, onOpenChange, saving, testId, wide, children }: { open: boolean; onOpenChange: (open: boolean) => void; saving: boolean; testId: string; wide?: boolean; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className={wide ? "max-h-[90vh] overflow-y-auto sm:max-w-2xl" : "max-h-[90vh] overflow-y-auto sm:max-w-lg"} data-testid={testId}>
        {open ? children : null}
      </DialogContent>
    </Dialog>
  );
}

/** A form: name, scale, criteria with their weights. A form a round uses keeps its criteria and scale. */
export function AppraisalFormDialog({ form, open, onOpenChange, onSaved }: { form: AppraisalFormView | null; open: boolean; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [name, setName] = useState("");
  const [scaleMax, setScaleMax] = useState(5);
  const [isActive, setIsActive] = useState(true);
  const [criteria, setCriteria] = useState<AppraisalCriterion[]>([]);
  const [saving, setSaving] = useState(false);
  const requestKey = useRequestKey("appraisal-form");
  useEffect(() => {
    if (!open) return;
    setName(form?.name ?? "");
    setScaleMax(form?.scaleMax ?? 5);
    setIsActive(form?.isActive ?? true);
    setCriteria(form?.criteria.map((criterion) => ({ ...criterion })) ?? [{ name: "", weight: 100 }]);
    requestKey.reset();
  }, [open, form, requestKey]);
  const locked = form?.inUse ?? false;
  const total = weightTotal(criteria);
  const problem = criteriaProblem(criteria);
  const set = (index: number, patch: Partial<AppraisalCriterion>) => setCriteria((list) => list.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    const body = locked ? { name, isActive } : { name, isActive, scaleMax, criteria };
    try {
      const headers = { "Idempotency-Key": requestKey.current() };
      if (form) await apiClient.patch(`/api/hr/appraisals/forms/${form.id}`, body, { headers });
      else await apiClient.post("/api/hr/appraisals/forms", body, { headers });
      requestKey.settle();
      toast.success(tSafe("hr.appraisals.saved", "Saved"));
      onSaved();
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error, tSafe("hr.appraisals.saveFailed", "It could not be saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Shell open={open} onOpenChange={onOpenChange} saving={saving} testId="appraisal-form-dialog" wide>
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{form ? tSafe("hr.appraisals.form.editTitle", "Change the form") : tSafe("hr.appraisals.form.newTitle", "New appraisal form")}</DialogTitle>
          <DialogDescription>{tSafe("hr.appraisals.form.description", "What people are scored on, and how much each counts. The weights add up to 100.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <div className="space-y-1.5">
            <Label htmlFor="appraisal-form-name" required>{tSafe("hr.appraisals.form.name", "Name")}</Label>
            <Input id="appraisal-form-name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} disabled={saving} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="appraisal-form-scale">{tSafe("hr.appraisals.form.scale", "Scores from 1 to")}</Label>
            <NumberInput id="appraisal-form-scale" className="w-24 tabular-nums" min={2} max={10} step={1} value={scaleMax} whenEmpty="keep" disabled={saving || locked} onValueChange={(next) => next !== undefined && setScaleMax(Math.round(next))} />
          </div>
        </div>
        {locked ? <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.form.locked", "A round uses this form: its criteria and scale stay as they are. Make a new form to change them.")}</p> : null}
        <div className="space-y-2">
          <Label>{tSafe("hr.appraisals.form.criteria", "Criteria")}</Label>
          {criteria.map((criterion, index) => (
            <div key={index} className="grid gap-2 rounded-lg border p-2 sm:grid-cols-[1fr_6rem_auto]">
              <Input
                aria-label={tSafe("hr.appraisals.form.criterionName", "Criterion")}
                placeholder={tSafe("hr.appraisals.form.criterionName", "Criterion")}
                value={criterion.name}
                maxLength={CRITERION_NAME_MAX}
                disabled={saving || locked}
                onChange={(event) => set(index, { name: event.target.value })}
              />
              <NumberInput
                aria-label={tSafe("hr.appraisals.form.weight", "Weight")}
                className="tabular-nums"
                min={0}
                max={100}
                step={1}
                value={criterion.weight}
                whenEmpty={0}
                disabled={saving || locked}
                onValueChange={(next) => set(index, { weight: next ?? 0 })}
              />
              <Button type="button" variant="ghost" size="icon" disabled={saving || locked || criteria.length <= 1} onClick={() => setCriteria((list) => list.filter((_, at) => at !== index))} aria-label={tSafe("hr.appraisals.form.remove", "Remove")}>
                <Trash2 className="h-4 w-4" />
              </Button>
              <Input
                className="sm:col-span-3"
                placeholder={tSafe("hr.appraisals.form.criterionHint", "What a good score means (optional)")}
                value={criterion.description ?? ""}
                maxLength={500}
                disabled={saving || locked}
                onChange={(event) => set(index, { description: event.target.value })}
              />
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="outline" size="sm" disabled={saving || locked || criteria.length >= APPRAISAL_CRITERIA_MAX} onClick={() => setCriteria((list) => [...list, { name: "", weight: Math.max(0, 100 - total) }])}>
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("hr.appraisals.form.add", "Add a criterion")}
            </Button>
            <p className={problem === "weights_total" ? "text-destructive text-xs" : "text-muted-foreground text-xs"}>{tSafe("hr.appraisals.form.total", "Weights add up to {total} of 100", { total })}</p>
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={isActive} onCheckedChange={setIsActive} disabled={saving} />
          {tSafe("hr.appraisals.form.active", "Can be used for new rounds")}
        </label>
        <DialogFooter>
          <Button type="submit" disabled={saving || !name.trim() || (!locked && problem !== null)}>
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("common.save", "Save")}
          </Button>
        </DialogFooter>
      </form>
    </Shell>
  );
}

const blankGroup: HrAppliesTo = { everyone: true };

/** A round: its name, form, period, due day, own review, and who it is for. Changed only while a draft. */
export function AppraisalCycleDialog({
  cycle,
  options,
  open,
  onOpenChange,
  onSaved,
}: {
  cycle: AppraisalCycleView | null;
  options: AppraisalFormOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [name, setName] = useState("");
  const [formId, setFormId] = useState("");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [dueDay, setDueDay] = useState("");
  const [selfReview, setSelfReview] = useState(true);
  const [group, setGroup] = useState<HrAppliesTo>(blankGroup);
  const [saving, setSaving] = useState(false);
  const requestKey = useRequestKey("appraisal-cycle");
  useEffect(() => {
    if (!open) return;
    setName(cycle?.name ?? "");
    setFormId(cycle?.formId ?? options.forms[0]?.id ?? "");
    setFromDay(cycle?.fromDay ?? "");
    setToDay(cycle?.toDay ?? "");
    setDueDay(cycle?.dueDay ?? "");
    setSelfReview(cycle?.selfReview ?? true);
    setGroup(cycle?.appliesTo ?? blankGroup);
    requestKey.reset();
  }, [open, cycle, options.forms, requestKey]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    const body = { name, formId, fromDay, toDay, dueDay: dueDay || null, selfReview, appliesTo: group };
    try {
      const headers = { "Idempotency-Key": requestKey.current() };
      if (cycle) await apiClient.patch(`/api/hr/appraisals/cycles/${cycle.id}`, body, { headers });
      else await apiClient.post("/api/hr/appraisals/cycles", body, { headers });
      requestKey.settle();
      toast.success(tSafe("hr.appraisals.saved", "Saved"));
      onSaved();
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error, tSafe("hr.appraisals.saveFailed", "It could not be saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Shell open={open} onOpenChange={onOpenChange} saving={saving} testId="appraisal-cycle-dialog" wide>
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{cycle ? tSafe("hr.appraisals.cycle.editTitle", "Change the round") : tSafe("hr.appraisals.cycle.newTitle", "New appraisal round")}</DialogTitle>
          <DialogDescription>{tSafe("hr.appraisals.cycle.description", "A round is saved as a draft. Opening it makes an appraisal for each person in it, with the manager on their file as the reviewer.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="appraisal-cycle-name" required>{tSafe("hr.appraisals.form.name", "Name")}</Label>
            <Input id="appraisal-cycle-name" value={name} maxLength={120} placeholder={tSafe("hr.appraisals.cycle.namePlaceholder", "Yearly review 2027")} onChange={(event) => setName(event.target.value)} disabled={saving} required />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="appraisal-cycle-form" required>{tSafe("hr.appraisals.cycle.form", "Form")}</Label>
            <Select value={formId} onValueChange={setFormId} disabled={saving}>
              <SelectTrigger id="appraisal-cycle-form">
                <SelectValue placeholder={tSafe("hr.appraisals.cycle.noForms", "Make a form first")} />
              </SelectTrigger>
              <SelectContent>
                {options.forms.map((form) => (
                  <SelectItem key={form.id} value={form.id}>
                    {form.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="appraisal-cycle-from" required>{tSafe("hr.appraisals.cycle.from", "Period from")}</Label>
            <DateField id="appraisal-cycle-from" value={fromDay} onChange={setFromDay} disabled={saving} yearPicker />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="appraisal-cycle-to" required>{tSafe("hr.appraisals.cycle.to", "Period to")}</Label>
            <DateField id="appraisal-cycle-to" value={toDay} onChange={setToDay} disabled={saving} yearPicker />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="appraisal-cycle-due">{tSafe("hr.appraisals.cycle.due", "Due by (optional)")}</Label>
            <DateField id="appraisal-cycle-due" value={dueDay} onChange={setDueDay} disabled={saving} />
          </div>
          <label className="flex items-center gap-2 self-end text-sm">
            <Switch checked={selfReview} onCheckedChange={setSelfReview} disabled={saving} />
            {tSafe("hr.appraisals.cycle.selfReview", "People review themselves first")}
          </label>
        </div>
        <GroupFields value={group} onChange={setGroup} options={options satisfies GroupOptions} disabled={saving} idPrefix="appraisal-cycle" />
        <DialogFooter>
          <Button type="submit" disabled={saving || !name.trim() || !formId || !fromDay || !toDay}>
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("common.save", "Save")}
          </Button>
        </DialogFooter>
      </form>
    </Shell>
  );
}

/** A round's appraisals, and what may be done to the round: open, close, change or remove a draft. */
export function AppraisalCycleDetail({
  cycle,
  open,
  onOpenChange,
  onChanged,
  onEdit,
  onOpenAppraisal,
  onProposePay,
  reload,
}: {
  cycle: AppraisalCycleView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
  onEdit: (cycle: AppraisalCycleView) => void;
  onOpenAppraisal: (id: string) => void;
  /** Pay changes are on and the viewer may propose them: a closed round offers its suggested raises. */
  onProposePay?: (cycle: AppraisalCycleView) => void;
  reload: number;
}) {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [appraisals, setAppraisals] = useState<AppraisalView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const requestKey = useRequestKey("appraisal-cycle-action");
  useEffect(() => {
    if (!open || !cycle) return;
    setAppraisals(null);
    let live = true;
    apiClient
      .get<{ appraisals: AppraisalView[] }>("/api/hr/appraisals", { query: { cycleId: cycle.id } })
      .then((answer) => live && setAppraisals(answer.appraisals))
      .catch((error) => {
        if (live) setAppraisals([]);
        toast.error(text.error(error, tSafe("hr.appraisals.loadFailed", "The appraisal could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [open, cycle, reload, tSafe, text]);

  const act = async (action: "open" | "close" | "delete") => {
    if (!cycle) return;
    setBusy(action);
    try {
      if (action === "delete") await apiClient.delete(`/api/hr/appraisals/cycles/${cycle.id}`);
      else await apiClient.post(`/api/hr/appraisals/cycles/${cycle.id}`, { action }, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(
        action === "open"
          ? tSafe("hr.appraisals.cycle.opened", "The round is open: everyone in it has been told")
          : action === "close"
            ? tSafe("hr.appraisals.cycle.closed", "The round is closed")
            : tSafe("hr.appraisals.cycle.removed", "The draft round was removed"),
      );
      onChanged();
      if (action !== "open") onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error, tSafe("hr.appraisals.stepFailed", "That step could not be taken")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Shell open={open && cycle !== null} onOpenChange={onOpenChange} saving={busy !== null} testId="appraisal-cycle-detail" wide>
      {cycle ? (
        <div className="space-y-4">
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              {cycle.name}
              <Badge variant="outline" className={CYCLE_STATUS_BADGE[cycle.status]}>
                {text.cycleStatus(cycle.status)}
              </Badge>
            </DialogTitle>
            <DialogDescription>
              {cycle.formName} · {text.range(cycle.fromDay, cycle.toDay)}
              {cycle.dueDay ? ` · ${tSafe("hr.appraisals.dueOn", "Due {date}", { date: text.day(cycle.dueDay) })}` : ""}
            </DialogDescription>
          </DialogHeader>
          {cycle.status === "draft" ? (
            <p className="text-muted-foreground text-sm">{tSafe("hr.appraisals.cycle.draftNote", "Nobody is in it yet: opening it makes the appraisals.")}</p>
          ) : (
            <AppraisalList appraisals={appraisals} onOpen={onOpenAppraisal} show="person" testId="appraisal-cycle-list" />
          )}
          <DialogFooter className="flex-wrap gap-2">
            {cycle.status === "draft" ? (
              <>
                <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => void act("delete")}>
                  <Trash2 className="me-2 h-4 w-4" />
                  {tSafe("hr.appraisals.form.remove", "Remove")}
                </Button>
                <Button type="button" variant="outline" disabled={busy !== null} onClick={() => onEdit(cycle)}>
                  {tSafe("hr.appraisals.cycle.edit", "Change")}
                </Button>
                <Button type="button" disabled={busy !== null} onClick={() => void act("open")} data-testid="appraisal-cycle-open">
                  {busy === "open" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                  {tSafe("hr.appraisals.cycle.open", "Open the round")}
                </Button>
              </>
            ) : cycle.status === "open" ? (
              <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void act("close")}>
                {tSafe("hr.appraisals.cycle.close", "Close the round")}
              </Button>
            ) : onProposePay ? (
              <Button type="button" variant="outline" onClick={() => onProposePay(cycle)} data-testid="appraisal-cycle-propose-pay">
                {tSafe("hr.appraisals.cycle.proposePay", "Propose pay changes")}
              </Button>
            ) : null}
          </DialogFooter>
        </div>
      ) : null}
    </Shell>
  );
}

/** A training: its name, how many months it holds, who must have it. */
export function TrainingDialog({
  training,
  options,
  open,
  onOpenChange,
  onSaved,
}: {
  training: TrainingView | null;
  options: GroupOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [name, setName] = useState("");
  const [months, setMonths] = useState<number | undefined>(undefined);
  const [isActive, setIsActive] = useState(true);
  const [group, setGroup] = useState<HrAppliesTo>({ everyone: false });
  const [saving, setSaving] = useState(false);
  const requestKey = useRequestKey("training");
  useEffect(() => {
    if (!open) return;
    setName(training?.name ?? "");
    setMonths(training?.validMonths ?? undefined);
    setIsActive(training?.isActive ?? true);
    setGroup(training?.requiredFor ?? { everyone: false });
    requestKey.reset();
  }, [open, training, requestKey]);
  const required = group.everyone || (group.departmentIds?.length ?? 0) + (group.jobTitles?.length ?? 0) + (group.roleIds?.length ?? 0) > 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    const body = { name, validMonths: months ?? null, isActive, requiredFor: group };
    try {
      const headers = { "Idempotency-Key": requestKey.current() };
      if (training) await apiClient.patch(`/api/hr/trainings/${training.id}`, body, { headers });
      else await apiClient.post("/api/hr/trainings", body, { headers });
      requestKey.settle();
      toast.success(tSafe("hr.appraisals.saved", "Saved"));
      onSaved();
      onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error, tSafe("hr.appraisals.saveFailed", "It could not be saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Shell open={open} onOpenChange={onOpenChange} saving={saving} testId="training-dialog" wide>
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{training ? tSafe("hr.trainings.editTitle", "Change the training") : tSafe("hr.trainings.newTitle", "New training")}</DialogTitle>
          <DialogDescription>{tSafe("hr.trainings.dialogDescription", "How long it holds once done, and who must have it.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
          <div className="space-y-1.5">
            <Label htmlFor="training-name" required>{tSafe("hr.appraisals.form.name", "Name")}</Label>
            <Input id="training-name" value={name} maxLength={120} placeholder={tSafe("hr.trainings.namePlaceholder", "Food safety")} onChange={(event) => setName(event.target.value)} disabled={saving} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="training-months">{tSafe("hr.trainings.months", "Holds for (months)")}</Label>
            <NumberInput id="training-months" className="w-28 tabular-nums" min={1} max={TRAINING_MONTHS_MAX} step={1} value={months} whenEmpty={undefined} placeholder={tSafe("hr.trainings.forever", "Always")} disabled={saving} onValueChange={(next) => setMonths(next === undefined ? undefined : Math.round(next))} />
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>{tSafe("hr.trainings.requiredFor", "Who must have it")}</Label>
          <Select value={group.everyone ? "everyone" : "some"} onValueChange={(next) => setGroup(next === "everyone" ? { everyone: true } : { everyone: false })} disabled={saving}>
            <SelectTrigger aria-label={tSafe("hr.trainings.requiredFor", "Who must have it")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="everyone">{tSafe("hr.appraisals.group.everyone", "Everyone")}</SelectItem>
              <SelectItem value="some">{tSafe("hr.trainings.some", "Some departments, job titles or roles (none ticked: nobody must)")}</SelectItem>
            </SelectContent>
          </Select>
          {!group.everyone ? <GroupFields value={group} onChange={setGroup} options={options} disabled={saving} idPrefix="training" allowEveryone={false} /> : null}
          {!required ? <p className="text-muted-foreground text-xs">{tSafe("hr.trainings.optional", "Nobody must have it: records are kept, but nobody is listed as missing it.")}</p> : null}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={isActive} onCheckedChange={setIsActive} disabled={saving} />
          {tSafe("hr.trainings.active", "In use")}
        </label>
        <DialogFooter>
          <Button type="submit" disabled={saving || !name.trim()}>
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("common.save", "Save")}
          </Button>
        </DialogFooter>
      </form>
    </Shell>
  );
}
