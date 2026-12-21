"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Award } from "@/components/icons/i/award";
import { GraduationCap } from "@/components/icons/i/graduation-cap";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { HrTabs, type HrTab } from "@/components/hr/hr-tabs";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient } from "@/lib/api/client";
import { NewPayChangeBatchDialog, PayChangeBatchDialog } from "@/components/hr/payroll/pay-change-batch-dialogs";
import type { AppraisalCycleView, AppraisalFormOptions, AppraisalFormView, AppraisalView } from "@/lib/hr/appraisals";
import type { PayChangeBatchCreated } from "@/lib/hr/pay-changes";
import type { TrainingCompliance, TrainingFormOptions, TrainingView } from "@/lib/hr/trainings";
import { AppraisalDialog, AppraisalList, CYCLE_STATUS_BADGE, TrainingStateBadge, usePerformanceText } from "./appraisal-ui";
import { AppraisalCycleDetail, AppraisalCycleDialog, AppraisalFormDialog, TrainingDialog } from "./performance-dialogs";

/**
 * HR → Performance (docs/HRM2_PLAN.md §4.13, §4.14): appraisals and
 * training, each tab only while its switch in Settings → HR is on.
 *
 * - **Appraisals**: the ones waiting for the viewer as reviewer (anyone
 *   with `hr.view` may be someone's manager); and with
 *   `hr.manage_appraisals` the rounds (a row opens its appraisals) and the
 *   forms.
 * - **Training**: who misses a training they must have, or whose record has
 *   run out or soon will; and the list of trainings (`hr.manage_training`
 *   keeps it).
 *
 * A closed round offers "Propose pay changes" while pay changes are on: a
 * draft batch of the raises its bands suggest (lib/hr/pay-changes.ts), opened
 * here to be checked and submitted.
 */
export function PerformanceContent({ permissions, features = [] }: HrContentProps): ReactNode {
  const { tSafe } = usePerformanceText();
  const tabs: HrTab[] = [
    ...(features.includes("appraisal") ? [{ key: "appraisals", label: tSafe("hr.common.tabs.appraisals", "Appraisals"), icon: Award, content: <AppraisalsSection permissions={permissions} payChangesOn={features.includes("payChanges")} /> }] : []),
    ...(features.includes("training") ? [{ key: "training", label: tSafe("hr.common.tabs.training", "Training"), icon: GraduationCap, content: <TrainingSection permissions={permissions} /> }] : []),
  ];
  return <HrTabs testId="hr-performance-tabs" tabs={tabs} />;
}

/** The day after a round's period: when its raises start unless changed. */
function dayAfter(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, date! + 1)).toISOString().slice(0, 10);
}

function AppraisalsSection({ permissions, payChangesOn }: { permissions: readonly string[]; payChangesOn: boolean }) {
  const text = usePerformanceText();
  const { tSafe } = text;
  const canManage = hasPermission(permissions, "hr.manage_appraisals");
  const canProposePay = canManage && payChangesOn && hasPermission(permissions, "hr.propose_pay_change") && hasPermission(permissions, "hr.view_private");
  const [mine, setMine] = useState<AppraisalView[] | null>(null);
  const [cycles, setCycles] = useState<AppraisalCycleView[] | null>(null);
  const [forms, setForms] = useState<AppraisalFormView[] | null>(null);
  const [options, setOptions] = useState<AppraisalFormOptions | null>(null);
  const [reload, setReload] = useState(0);
  const [opened, setOpened] = useState<string | null>(null);
  const [editingForm, setEditingForm] = useState<{ form: AppraisalFormView | null } | null>(null);
  const [editingCycle, setEditingCycle] = useState<{ cycle: AppraisalCycleView | null } | null>(null);
  const [viewing, setViewing] = useState<AppraisalCycleView | null>(null);
  const [proposing, setProposing] = useState<AppraisalCycleView | null>(null);
  const [batch, setBatch] = useState<{ id: string; skipped: PayChangeBatchCreated["skipped"] } | null>(null);
  const refresh = useCallback(() => setReload((value) => value + 1), []);
  const closeAppraisal = useCallback(() => setOpened(null), []);

  useEffect(() => {
    let live = true;
    const loads: Array<Promise<unknown>> = [apiClient.get<{ appraisals: AppraisalView[] }>("/api/hr/appraisals", { query: { mine: "reviewer" } }).then((answer) => live && setMine(answer.appraisals))];
    if (canManage) {
      loads.push(
        apiClient.get<{ cycles: AppraisalCycleView[] }>("/api/hr/appraisals/cycles").then((answer) => {
          if (!live) return;
          setCycles(answer.cycles);
          setViewing((current) => (current ? (answer.cycles.find((cycle) => cycle.id === current.id) ?? null) : null));
        }),
        apiClient.get<{ forms: AppraisalFormView[] }>("/api/hr/appraisals/forms").then((answer) => live && setForms(answer.forms)),
        apiClient.get<AppraisalFormOptions>("/api/hr/appraisals/options").then((answer) => live && setOptions(answer)),
      );
    }
    Promise.all(loads).catch((error) => live && toast.error(text.error(error, tSafe("hr.appraisals.loadFailed", "The appraisal could not be loaded"))));
    return () => {
      live = false;
    };
  }, [canManage, reload, tSafe, text]);

  const waiting = mine?.filter((appraisal) => appraisal.actions.length > 0) ?? null;

  return (
    <div className="space-y-6" data-testid="hr-performance-appraisals">
      <section className="space-y-2">
        <div>
          <p className="font-medium">{tSafe("hr.appraisals.toReview", "Waiting for your review")}</p>
          <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.toReviewHint", "The appraisals of the people you manage. Only you and HR see your scores until they are shared.")}</p>
        </div>
        <AppraisalList appraisals={waiting} onOpen={setOpened} show="person" testId="appraisals-to-review" />
      </section>

      {canManage ? (
        <>
          <section className="space-y-2" data-testid="appraisal-cycles">
            <div className="flex flex-wrap items-center gap-2">
              <div>
                <p className="font-medium">{tSafe("hr.appraisals.cyclesTitle", "Rounds")}</p>
                <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.cyclesHint", "Each round appraises a group of people for a period with one form.")}</p>
              </div>
              <Button type="button" size="sm" className="sm:ms-auto" disabled={!options || options.forms.length === 0} onClick={() => setEditingCycle({ cycle: null })} data-testid="appraisal-cycle-new">
                <Plus className="me-1.5 h-4 w-4" />
                {tSafe("hr.appraisals.cycle.newTitle", "New appraisal round")}
              </Button>
            </div>
            {options && options.forms.length === 0 ? <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.cycle.noForms", "Make a form first")}</p> : null}
            {cycles && cycles.length === 0 ? (
              <p className="text-muted-foreground text-sm">{tSafe("hr.appraisals.cyclesEmpty", "No rounds yet.")}</p>
            ) : (
              <TableFrame>
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("hr.appraisals.form.name", "Name")}</TableHead>
                    <TableHead className="hidden sm:table-cell">{tSafe("hr.appraisals.cycle.period", "Period")}</TableHead>
                    <TableHead className="text-end">{tSafe("hr.appraisals.cycle.progress", "Done")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(cycles ?? []).map((cycle) => (
                    <TableRow key={cycle.id} className="cursor-pointer" onClick={() => setViewing(cycle)} data-testid={`appraisal-cycle-${cycle.id}`}>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{cycle.name}</span>
                          <Badge variant="outline" className={CYCLE_STATUS_BADGE[cycle.status]}>
                            {text.cycleStatus(cycle.status)}
                          </Badge>
                        </div>
                        <p className="text-muted-foreground text-xs">{cycle.formName}</p>
                      </TableCell>
                      <TableCell className="hidden sm:table-cell">{text.range(cycle.fromDay, cycle.toDay)}</TableCell>
                      <TableCell className="text-end tabular-nums">
                        {cycle.status === "draft" ? "—" : `${cycle.counts.shared + cycle.counts.acknowledged} / ${cycle.total}`}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            )}
          </section>

          <section className="space-y-2" data-testid="appraisal-forms">
            <div className="flex flex-wrap items-center gap-2">
              <div>
                <p className="font-medium">{tSafe("hr.appraisals.formsTitle", "Forms")}</p>
                <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.form.description", "What people are scored on, and how much each counts. The weights add up to 100.")}</p>
              </div>
              <Button type="button" size="sm" variant="outline" className="sm:ms-auto" onClick={() => setEditingForm({ form: null })} data-testid="appraisal-form-new">
                <Plus className="me-1.5 h-4 w-4" />
                {tSafe("hr.appraisals.form.newTitle", "New appraisal form")}
              </Button>
            </div>
            {forms && forms.length === 0 ? (
              <p className="text-muted-foreground text-sm">{tSafe("hr.appraisals.formsEmpty", "No forms yet.")}</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {(forms ?? []).map((form) => (
                  <li key={form.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <p className="flex items-center gap-2 text-sm font-medium">
                        {form.name}
                        {!form.isActive ? <Badge variant="secondary">{tSafe("hr.appraisals.form.off", "Not in use")}</Badge> : null}
                      </p>
                      <p className="text-muted-foreground truncate text-xs">{form.criteria.map((criterion) => `${criterion.name} ${criterion.weight}`).join(" · ")}</p>
                    </div>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setEditingForm({ form })}>
                      <Pencil className="me-1.5 h-4 w-4" />
                      {tSafe("common.edit", "Edit")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}

      <AppraisalDialog appraisalId={opened} onOpenChange={(open) => (!open ? closeAppraisal() : undefined)} onChanged={refresh} />
      {canManage ? (
        <>
          <AppraisalFormDialog form={editingForm?.form ?? null} open={editingForm !== null} onOpenChange={(open) => !open && setEditingForm(null)} onSaved={refresh} />
          {options ? (
            <AppraisalCycleDialog cycle={editingCycle?.cycle ?? null} options={options} open={editingCycle !== null} onOpenChange={(open) => !open && setEditingCycle(null)} onSaved={refresh} />
          ) : null}
          <AppraisalCycleDetail
            cycle={viewing}
            open={viewing !== null && opened === null && editingCycle === null && proposing === null && batch === null}
            onOpenChange={(open) => !open && setViewing(null)}
            onChanged={refresh}
            onEdit={(cycle) => setEditingCycle({ cycle })}
            onOpenAppraisal={setOpened}
            onProposePay={canProposePay ? setProposing : undefined}
            reload={reload}
          />
        </>
      ) : null}
      {canProposePay ? (
        <>
          <NewPayChangeBatchDialog
            open={proposing !== null}
            onOpenChange={(open) => !open && setProposing(null)}
            onCreated={(created) => setBatch({ id: created.batch.id, skipped: created.skipped })}
            today={proposing ? dayAfter(proposing.toDay) : ""}
            round={proposing ? { id: proposing.id, name: proposing.name } : undefined}
          />
          <PayChangeBatchDialog
            batchId={batch?.id ?? null}
            skipped={batch?.skipped}
            canPropose
            canApprove={hasPermission(permissions, "hr.approve_pay_change")}
            onOpenChange={(open) => !open && setBatch(null)}
            onChanged={refresh}
          />
        </>
      ) : null}
    </div>
  );
}

function TrainingSection({ permissions }: { permissions: readonly string[] }) {
  const text = usePerformanceText();
  const { tSafe } = text;
  const canManage = hasPermission(permissions, "hr.manage_training");
  const [trainings, setTrainings] = useState<TrainingView[] | null>(null);
  const [options, setOptions] = useState<TrainingFormOptions | null>(null);
  const [compliance, setCompliance] = useState<TrainingCompliance | null>(null);
  const [editing, setEditing] = useState<{ training: TrainingView | null } | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    let live = true;
    Promise.all([
      apiClient.get<{ trainings: TrainingView[]; options: TrainingFormOptions }>("/api/hr/trainings"),
      apiClient.get<{ compliance: TrainingCompliance }>("/api/hr/trainings/compliance"),
    ])
      .then(([list, gaps]) => {
        if (!live) return;
        setTrainings(list.trainings);
        setOptions(list.options);
        setCompliance(gaps.compliance);
      })
      .catch((error) => live && toast.error(text.error(error, tSafe("hr.trainings.loadFailed", "The training records could not be loaded"))));
    return () => {
      live = false;
    };
  }, [reload, tSafe, text]);

  const monthsText = (months: number | null) => (months ? tSafe("hr.trainings.holdsMonths", "Holds {months} months", { months }) : tSafe("hr.trainings.holdsAlways", "Never runs out"));
  const whoText = (training: TrainingView) =>
    training.requiredFor.everyone
      ? tSafe("hr.trainings.forEveryone", "Everyone must have it")
      : (training.requiredFor.departmentIds?.length ?? 0) + (training.requiredFor.jobTitles?.length ?? 0) + (training.requiredFor.roleIds?.length ?? 0) > 0
        ? tSafe("hr.trainings.forSome", "Some people must have it")
        : tSafe("hr.trainings.forNobody", "Nobody must have it");

  return (
    <div className="space-y-6" data-testid="hr-performance-training">
      <section className="space-y-2" data-testid="training-compliance">
        <div>
          <p className="font-medium">{tSafe("hr.trainings.complianceTitle", "Who needs a training")}</p>
          <p className="text-muted-foreground text-xs">
            {tSafe("hr.trainings.complianceHint", "Everyone still employed who misses a training they must have, or whose record runs out within {days} days.", { days: compliance?.noticeDays ?? 30 })}
          </p>
        </div>
        {compliance ? (
          <StatStrip>
            <StatStripCell label={tSafe("hr.trainings.people", "People who must have one")} value={compliance.people} />
            <StatStripCell label={tSafe("hr.trainings.state.missing", "Not done")} value={compliance.missing} tone={compliance.missing > 0 ? "rose" : undefined} />
            <StatStripCell label={tSafe("hr.trainings.state.expired", "Run out")} value={compliance.expired} tone={compliance.expired > 0 ? "rose" : undefined} />
            <StatStripCell label={tSafe("hr.trainings.state.expiring", "Runs out soon")} value={compliance.expiring} />
          </StatStrip>
        ) : null}
        {compliance && compliance.rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.trainings.allGood", "Everyone has what they must have.")}</p>
        ) : compliance ? (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.trainings.person", "Person")}</TableHead>
                <TableHead>{tSafe("hr.trainings.training", "Training")}</TableHead>
                <TableHead className="text-end">{tSafe("hr.trainings.status", "Where they stand")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {compliance.rows.map((row) => (
                <TableRow key={`${row.employee.id}-${row.trainingId}`}>
                  <TableCell>
                    <Link href={`/hr/employees/${row.employee.id}?tab=training`} className="font-medium hover:underline">
                      {row.employee.name}
                    </Link>
                    <p className="text-muted-foreground text-xs">
                      {row.employee.code}
                      {row.employee.jobTitle ? ` · ${row.employee.jobTitle}` : ""}
                    </p>
                  </TableCell>
                  <TableCell>{row.trainingName}</TableCell>
                  <TableCell className="text-end">
                    <div className="flex flex-col items-end gap-0.5">
                      <TrainingStateBadge state={row.state} />
                      {row.expiresOn ? <span className="text-muted-foreground text-xs">{text.day(row.expiresOn)}</span> : null}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        ) : null}
      </section>

      <section className="space-y-2" data-testid="training-list">
        <div className="flex flex-wrap items-center gap-2">
          <div>
            <p className="font-medium">{tSafe("hr.trainings.listTitle", "Trainings")}</p>
            <p className="text-muted-foreground text-xs">{tSafe("hr.trainings.listHint", "Record who did each one on their HR file, under Training.")}</p>
          </div>
          {canManage ? (
            <Button type="button" size="sm" variant="outline" className="sm:ms-auto" onClick={() => setEditing({ training: null })} data-testid="training-new">
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("hr.trainings.newTitle", "New training")}
            </Button>
          ) : null}
        </div>
        {trainings && trainings.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.trainings.empty", "No trainings yet.")}</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {(trainings ?? []).map((training) => (
              <li key={training.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {training.name}
                    {!training.isActive ? <Badge variant="secondary">{tSafe("hr.appraisals.form.off", "Not in use")}</Badge> : null}
                  </p>
                  <p className="text-muted-foreground text-xs">
                    {monthsText(training.validMonths)} · {whoText(training)} · {tSafe("hr.trainings.peopleCount", "{count, plural, one {# person} other {# people}} recorded", { count: training.people })}
                  </p>
                </div>
                {canManage ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditing({ training })}>
                    <Pencil className="me-1.5 h-4 w-4" />
                    {tSafe("common.edit", "Edit")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canManage && options ? (
        <TrainingDialog training={editing?.training ?? null} options={options} open={editing !== null} onOpenChange={(open) => !open && setEditing(null)} onSaved={refresh} />
      ) : null}
    </div>
  );
}
