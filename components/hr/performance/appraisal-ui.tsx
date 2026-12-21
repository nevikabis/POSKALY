"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useMoney } from "@/components/accounting/accounting-ui";
import { EmptyState } from "@/components/common/empty-state";
import { formatDay } from "@/components/hr/employees/employee-ui";
import { DONE_BADGE, MUTED_BADGE, OPEN_BADGE, WARN_BADGE } from "@/components/hr/payroll/pay-ui";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { APPRAISAL_COMMENT_MAX, weightedScore, type AppraisalAction } from "@/lib/hr/appraisal-rules";
import type { AppraisalFacts, AppraisalView } from "@/lib/hr/appraisals";
import type { EmployeeListRow } from "@/lib/hr/employee-view";
import type { GroupOptions } from "@/lib/hr/hr-groups";
import type { AppraisalCriterion, AppraisalCycleStatus, AppraisalScores, AppraisalStatus, HrAppliesTo } from "@/lib/hr/hr-values";
import type { TrainingState } from "@/lib/hr/training-rules";
import { cn } from "@/lib/utils";

/**
 * The pieces of appraisals and training the screens share
 * (docs/HRM2_PLAN.md §4.13, §4.14): the words for each step, the score
 * picker, the "who is it for" fields, and the dialog that opens one
 * appraisal with the facts of its period beside it.
 */

export type Translate = ReturnType<typeof useFallbackTranslator>;

/** The words of appraisals and training. */
export function usePerformanceText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  return useMemo(() => {
    const status = (value: AppraisalStatus) =>
      ({
        self: tSafe("hr.appraisals.status.self", "Own review"),
        manager: tSafe("hr.appraisals.status.manager", "With the reviewer"),
        hr: tSafe("hr.appraisals.status.hr", "With HR"),
        shared: tSafe("hr.appraisals.status.shared", "Shared"),
        acknowledged: tSafe("hr.appraisals.status.acknowledged", "Read"),
      })[value];
    const cycleStatus = (value: AppraisalCycleStatus) =>
      ({
        draft: tSafe("hr.appraisals.cycleStatus.draft", "Draft"),
        open: tSafe("hr.appraisals.cycleStatus.open", "Open"),
        closed: tSafe("hr.appraisals.cycleStatus.closed", "Closed"),
      })[value];
    const trainingState = (value: TrainingState) =>
      ({
        valid: tSafe("hr.trainings.state.valid", "Up to date"),
        expiring: tSafe("hr.trainings.state.expiring", "Runs out soon"),
        expired: tSafe("hr.trainings.state.expired", "Run out"),
        missing: tSafe("hr.trainings.state.missing", "Not done"),
      })[value];
    return {
      tSafe,
      locale,
      day: (value: string | null | undefined) => formatDay(value, locale),
      range: (from: string, to: string) => `${formatDay(from, locale)} – ${formatDay(to, locale)}`,
      status,
      cycleStatus,
      trainingState,
      score: (value: number | null | undefined) => (value === null || value === undefined ? "—" : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)} / 100`),
      percent: (value: number | null | undefined) => (value === null || value === undefined ? "—" : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)}%`),
      error: (error: unknown, fallback: string) => describeApiError(error, fallback),
    };
  }, [tSafe, locale]);
}

export const APPRAISAL_STATUS_BADGE: Record<AppraisalStatus, string> = { self: WARN_BADGE, manager: WARN_BADGE, hr: OPEN_BADGE, shared: OPEN_BADGE, acknowledged: DONE_BADGE };
export const CYCLE_STATUS_BADGE: Record<AppraisalCycleStatus, string> = { draft: MUTED_BADGE, open: OPEN_BADGE, closed: DONE_BADGE };
export const TRAINING_STATE_BADGE: Record<TrainingState, string> = {
  valid: DONE_BADGE,
  expiring: WARN_BADGE,
  expired: "border-transparent bg-status-danger-soft text-status-danger-ink",
  missing: "border-transparent bg-status-danger-soft text-status-danger-ink",
};

export function AppraisalStatusBadge({ status }: { status: AppraisalStatus }) {
  const text = usePerformanceText();
  return (
    <Badge variant="outline" className={APPRAISAL_STATUS_BADGE[status]}>
      {text.status(status)}
    </Badge>
  );
}

export function TrainingStateBadge({ state }: { state: TrainingState }) {
  const text = usePerformanceText();
  return (
    <Badge variant="outline" className={TRAINING_STATE_BADGE[state]}>
      {text.trainingState(state)}
    </Badge>
  );
}

/** One score per criterion, 1 to the form's scale, as a row of buttons each. */
export function ScoreFields({
  criteria,
  scaleMax,
  scores,
  onChange,
  disabled,
  idPrefix,
}: {
  criteria: readonly AppraisalCriterion[];
  scaleMax: number;
  scores: AppraisalScores;
  onChange?: (scores: AppraisalScores) => void;
  disabled?: boolean;
  idPrefix: string;
}): ReactNode {
  const { tSafe } = usePerformanceText();
  return (
    <div className="space-y-3">
      {criteria.map((criterion, index) => (
        <div key={criterion.name} className="space-y-1" data-testid={`${idPrefix}-criterion-${index}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-medium">{criterion.name}</p>
            <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.weight", "Weight {weight}", { weight: criterion.weight })}</p>
          </div>
          {criterion.description ? <p className="text-muted-foreground text-xs">{criterion.description}</p> : null}
          <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={criterion.name}>
            {Array.from({ length: scaleMax }, (_, at) => at + 1).map((value) => {
              const chosen = scores[criterion.name] === value;
              return (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={chosen ? "default" : "outline"}
                  className="h-8 w-9 tabular-nums"
                  role="radio"
                  aria-checked={chosen}
                  disabled={disabled || !onChange}
                  onClick={() => onChange?.({ ...scores, [criterion.name]: value })}
                >
                  {value}
                </Button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Scores read back: each criterion and its score. */
function ScoreList({ criteria, scaleMax, scores }: { criteria: readonly AppraisalCriterion[]; scaleMax: number; scores: AppraisalScores | null | undefined }) {
  return (
    <ul className="divide-y rounded-lg border text-sm">
      {criteria.map((criterion) => (
        <li key={criterion.name} className="flex items-center justify-between gap-2 px-3 py-1.5">
          <span>{criterion.name}</span>
          <span className="tabular-nums">
            {scores?.[criterion.name] ?? "—"} / {scaleMax}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** "Who is it for": everyone, or some departments, job titles, roles. */
export function GroupFields({
  value,
  onChange,
  options,
  disabled,
  idPrefix,
  allowEveryone = true,
}: {
  value: HrAppliesTo;
  onChange: (value: HrAppliesTo) => void;
  options: GroupOptions;
  disabled?: boolean;
  idPrefix: string;
  allowEveryone?: boolean;
}): ReactNode {
  const { tSafe } = usePerformanceText();
  const toggle = (list: readonly string[] | undefined, entry: string, on: boolean) => (on ? [...(list ?? []), entry] : (list ?? []).filter((item) => item !== entry));
  const pick = (title: string, entries: Array<{ id: string; name: string }>, chosen: readonly string[] | undefined, key: "departmentIds" | "jobTitles" | "roleIds") =>
    entries.length === 0 ? null : (
      <div className="space-y-1.5">
        <p className="text-muted-foreground text-xs font-medium">{title}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {entries.map((entry) => (
            <label key={entry.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={(chosen ?? []).includes(entry.id)}
                disabled={disabled}
                onCheckedChange={(on) => onChange({ ...value, everyone: false, [key]: toggle(chosen, entry.id, on === true) })}
              />
              {entry.name}
            </label>
          ))}
        </div>
      </div>
    );
  return (
    <div className="space-y-3">
      {allowEveryone ? (
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-who`}>{tSafe("hr.appraisals.group.label", "Who it is for")}</Label>
          <Select value={value.everyone ? "everyone" : "some"} onValueChange={(next) => onChange(next === "everyone" ? { everyone: true } : { everyone: false })} disabled={disabled}>
            <SelectTrigger id={`${idPrefix}-who`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="everyone">{tSafe("hr.appraisals.group.everyone", "Everyone")}</SelectItem>
              <SelectItem value="some">{tSafe("hr.appraisals.group.some", "Some departments, job titles or roles")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {!value.everyone ? (
        <div className="space-y-3 rounded-lg border p-3">
          {pick(tSafe("hr.appraisals.group.departments", "Departments"), options.departments, value.departmentIds, "departmentIds")}
          {pick(
            tSafe("hr.appraisals.group.jobTitles", "Job titles"),
            options.jobTitles.map((title) => ({ id: title, name: title })),
            value.jobTitles,
            "jobTitles",
          )}
          {pick(tSafe("hr.appraisals.group.roles", "Roles"), options.roles, value.roleIds, "roleIds")}
          {options.departments.length + options.jobTitles.length + options.roles.length === 0 ? (
            <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.group.nothing", "No departments, job titles or roles yet.")}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** What posify knows of the round's period, beside the scores. */
function FactsPanel({ appraisalId }: { appraisalId: string }) {
  const text = usePerformanceText();
  const { tSafe } = text;
  const money = useMoney();
  const [facts, setFacts] = useState<AppraisalFacts | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    apiClient
      .get<{ facts: AppraisalFacts }>(`/api/hr/appraisals/${appraisalId}/facts`)
      .then((answer) => live && setFacts(answer.facts))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [appraisalId]);
  if (failed) return null;
  if (!facts) return <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />;
  return (
    <div className="space-y-2" data-testid="appraisal-facts">
      <p className="text-sm font-medium">{tSafe("hr.appraisals.facts.title", "Beside it: {period}", { period: text.range(facts.from, facts.to) })}</p>
      {facts.attendance ? (
        <StatStrip>
          <StatStripCell label={tSafe("hr.appraisals.facts.present", "Days worked")} value={facts.attendance.presentDays} />
          <StatStripCell label={tSafe("hr.appraisals.facts.absent", "Absent")} value={facts.attendance.absentDays} tone={facts.attendance.absentDays > 0 ? "rose" : undefined} />
          <StatStripCell
            label={tSafe("hr.appraisals.facts.late", "Late")}
            value={facts.attendance.lateDays}
            hint={tSafe("hr.appraisals.facts.lateMinutes", "{minutes} minutes", { minutes: facts.attendance.lateMinutes })}
          />
          <StatStripCell label={tSafe("hr.appraisals.facts.early", "Left early")} value={facts.attendance.earlyDays} />
          <StatStripCell label={tSafe("hr.appraisals.facts.leave", "On leave")} value={facts.attendance.leaveDays} />
        </StatStrip>
      ) : null}
      {facts.sales || (facts.till && facts.till.allowed && facts.till.hasLogin) ? (
        <StatStrip>
          {facts.sales ? (
            <>
              <StatStripCell label={tSafe("hr.appraisals.facts.sales", "Sales as salesperson")} value={facts.sales.count} />
              <StatStripCell label={tSafe("hr.appraisals.facts.net", "Net sales")} value={money(facts.sales.net)} />
            </>
          ) : null}
          {facts.till && facts.till.allowed && facts.till.hasLogin ? (
            <>
              <StatStripCell label={tSafe("hr.appraisals.facts.voids", "Sales voided")} value={facts.till.sales.voided} />
              <StatStripCell label={tSafe("hr.appraisals.facts.refunds", "Refunds given")} value={facts.till.refunds.count} hint={money(facts.till.refunds.amount)} />
              <StatStripCell
                label={tSafe("hr.appraisals.facts.drawers", "Drawers off the count")}
                value={facts.till.drawers.short + facts.till.drawers.over}
                hint={tSafe("hr.appraisals.facts.drawersClosed", "of {count} closed", { count: facts.till.drawers.closed })}
              />
            </>
          ) : null}
        </StatStrip>
      ) : !facts.salesAllowed ? null : !facts.hasLogin ? (
        <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.facts.noLogin", "No login: no sales or till record of theirs.")}</p>
      ) : null}
      <p className="text-muted-foreground text-xs">
        {facts.notes.warnings === null
          ? tSafe("hr.appraisals.facts.praiseOnly", "{praise} praise notes in the period.", { praise: facts.notes.praise })
          : tSafe("hr.appraisals.facts.notes", "{praise} praise notes and {warnings} warnings in the period.", { praise: facts.notes.praise, warnings: facts.notes.warnings })}
      </p>
      {facts.notes.recent.length > 0 ? (
        <ul className="space-y-1 text-xs">
          {facts.notes.recent.map((note, index) => (
            <li key={index} className="bg-muted/50 rounded px-2 py-1">
              <span className="font-medium">{note.kind === "warning" ? tSafe("hr.appraisals.facts.warning", "Warning") : tSafe("hr.appraisals.facts.praise", "Praise")}</span>
              {" · "}
              {text.day(note.at.slice(0, 10))} · {note.body}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** Picks the reviewer: someone still employed, found by name or code. */
function ReviewerPicker({ value, onChange, exclude, disabled }: { value: string; onChange: (id: string) => void; exclude: string; disabled?: boolean }) {
  const { tSafe } = usePerformanceText();
  const [options, setOptions] = useState<Array<{ value: string; label: string }>>([]);
  const search = useCallback(
    async (query: string) => {
      try {
        const answer = await apiClient.get<{ items: EmployeeListRow[] }>("/api/hr/employees", { query: { search: query || undefined, status: "active", limit: 50 } });
        setOptions(answer.items.filter((row) => row.id !== exclude).map((row) => ({ value: row.id, label: `${row.name} (${row.code})` })));
      } catch {
        setOptions([]);
      }
    },
    [exclude],
  );
  useEffect(() => {
    void search("");
  }, [search]);
  return (
    <SearchableSelect
      options={options}
      value={value}
      onValueChange={onChange}
      onSearch={(query) => void search(query)}
      placeholder={tSafe("hr.appraisals.reviewerPick", "Pick the reviewer")}
      disabled={disabled}
    />
  );
}

/**
 * One appraisal for HR's screens: the person, the step, their own review,
 * the reviewer's scores (to give, or to read), the facts of the period, and
 * the steps the viewer may take. Scores and comments the viewer may not
 * read never reach the screen.
 */
export function AppraisalDialog({ appraisalId, onOpenChange, onChanged }: { appraisalId: string | null; onOpenChange: (open: boolean) => void; onChanged?: () => void }): ReactNode {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [appraisal, setAppraisal] = useState<AppraisalView | null>(null);
  const [scores, setScores] = useState<AppraisalScores>({});
  const [comment, setComment] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [busy, setBusy] = useState<AppraisalAction | null>(null);
  const requestKey = useRequestKey("appraisal-step");
  // The parent may pass a new function each render: the load must not run again for that.
  const close = useRef(onOpenChange);
  useEffect(() => {
    close.current = onOpenChange;
  }, [onOpenChange]);

  useEffect(() => {
    setAppraisal(null);
    if (!appraisalId) return;
    let live = true;
    apiClient
      .get<{ appraisal: AppraisalView }>(`/api/hr/appraisals/${appraisalId}`)
      .then(({ appraisal: loaded }) => {
        if (!live) return;
        setAppraisal(loaded);
        setScores(loaded.scores ?? {});
        setComment(loaded.comment ?? "");
        setReviewer(loaded.reviewer?.id ?? "");
        requestKey.reset();
      })
      .catch((error) => {
        toast.error(text.error(error, tSafe("hr.appraisals.loadFailed", "The appraisal could not be loaded")));
        close.current(false);
      });
    return () => {
      live = false;
    };
  }, [appraisalId, requestKey, tSafe, text]);

  const act = async (action: AppraisalAction) => {
    if (!appraisal) return;
    setBusy(action);
    const body =
      action === "save" || action === "submit"
        ? { action, scores, comment, version: appraisal.version }
        : action === "reviewer"
          ? { action, reviewerEmployeeId: reviewer || null, version: appraisal.version }
          : { action, version: appraisal.version };
    try {
      const answer = await apiClient.post<{ appraisal: AppraisalView }>(`/api/hr/appraisals/${appraisal.id}`, body, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      setAppraisal(answer.appraisal);
      setScores(answer.appraisal.scores ?? scores);
      toast.success(tSafe("hr.appraisals.saved", "Saved"));
      onChanged?.();
      if (action !== "save" && action !== "reviewer") onOpenChange(false);
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error, tSafe("hr.appraisals.stepFailed", "That step could not be taken")));
    } finally {
      setBusy(null);
    }
  };

  const can = (action: AppraisalAction) => appraisal?.actions.includes(action) ?? false;
  const scoring = can("save") || can("submit");
  const preview = appraisal ? weightedScore(appraisal.form.criteria, scores, appraisal.form.scaleMax) : null;

  return (
    <Dialog open={appraisalId !== null} onOpenChange={(open) => (busy ? undefined : onOpenChange(open))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="appraisal-dialog">
        {!appraisal ? (
          <Loader2 className="text-muted-foreground mx-auto h-5 w-5 animate-spin" />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                {appraisal.employee.name}
                <AppraisalStatusBadge status={appraisal.status} />
              </DialogTitle>
              <DialogDescription>
                {appraisal.cycle.name} · {text.range(appraisal.cycle.fromDay, appraisal.cycle.toDay)} · {appraisal.form.name}
                {appraisal.reviewer ? ` · ${tSafe("hr.appraisals.reviewerIs", "Reviewer: {name}", { name: appraisal.reviewer.name })}` : ` · ${tSafe("hr.appraisals.noReviewer", "No reviewer")}`}
              </DialogDescription>
            </DialogHeader>

            {appraisal.hidden && appraisal.selfScores === undefined ? (
              <p className="text-muted-foreground text-sm">{tSafe("hr.appraisals.private", "The scores and comments are private: they take the permission to see private details.")}</p>
            ) : null}

            {!appraisal.hidden ? <FactsPanel appraisalId={appraisal.id} /> : null}

            {appraisal.selfScores ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">{tSafe("hr.appraisals.ownReview", "Their own review")}</p>
                <ScoreList criteria={appraisal.form.criteria} scaleMax={appraisal.form.scaleMax} scores={appraisal.selfScores} />
                {appraisal.selfComment ? <p className="text-muted-foreground text-sm whitespace-pre-line">{appraisal.selfComment}</p> : null}
              </div>
            ) : null}

            {scoring ? (
              <div className="space-y-3">
                <p className="text-sm font-medium">{tSafe("hr.appraisals.yourScores", "Your scores")}</p>
                <ScoreFields criteria={appraisal.form.criteria} scaleMax={appraisal.form.scaleMax} scores={scores} onChange={setScores} disabled={busy !== null} idPrefix="appraisal-score" />
                <div className="space-y-1.5">
                  <Label htmlFor="appraisal-comment">{tSafe("hr.appraisals.comment", "Comment")}</Label>
                  <Textarea id="appraisal-comment" rows={4} maxLength={APPRAISAL_COMMENT_MAX} value={comment} onChange={(event) => setComment(event.target.value)} disabled={busy !== null} />
                </div>
                <p className="text-muted-foreground text-xs">{tSafe("hr.appraisals.finalPreview", "Final score: {score}", { score: text.score(preview) })}</p>
              </div>
            ) : !appraisal.hidden && appraisal.scores ? (
              <div className="space-y-2">
                <p className="text-sm font-medium">{tSafe("hr.appraisals.reviewerScores", "The reviewer's scores")}</p>
                <ScoreList criteria={appraisal.form.criteria} scaleMax={appraisal.form.scaleMax} scores={appraisal.scores} />
                {appraisal.comment ? <p className="text-muted-foreground text-sm whitespace-pre-line">{appraisal.comment}</p> : null}
                <StatStrip>
                  <StatStripCell label={tSafe("hr.appraisals.final", "Final score")} value={text.score(appraisal.finalScore)} strong />
                  <StatStripCell label={tSafe("hr.appraisals.suggested", "Suggested raise")} value={text.percent(appraisal.suggestedPercent)} />
                </StatStrip>
              </div>
            ) : null}

            {can("reviewer") ? (
              <div className="space-y-1.5">
                <Label>{tSafe("hr.appraisals.reviewer", "Reviewer")}</Label>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="min-w-56 flex-1">
                    <ReviewerPicker value={reviewer} onChange={setReviewer} exclude={appraisal.employee.id} disabled={busy !== null} />
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={busy !== null || reviewer === (appraisal.reviewer?.id ?? "")} onClick={() => void act("reviewer")}>
                    {tSafe("hr.appraisals.changeReviewer", "Change reviewer")}
                  </Button>
                </div>
              </div>
            ) : null}

            <DialogFooter className="flex-wrap gap-2">
              {can("skipSelf") ? (
                <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void act("skipSelf")}>
                  {tSafe("hr.appraisals.skipSelf", "Skip their own review")}
                </Button>
              ) : null}
              {can("save") ? (
                <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void act("save")}>
                  {busy === "save" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                  {tSafe("hr.appraisals.saveDraft", "Save for later")}
                </Button>
              ) : null}
              {can("submit") ? (
                <Button type="button" disabled={busy !== null || preview === null} onClick={() => void act("submit")} data-testid="appraisal-submit">
                  {busy === "submit" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                  {tSafe("hr.appraisals.submit", "Send to HR")}
                </Button>
              ) : null}
              {can("return") ? (
                <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void act("return")}>
                  {tSafe("hr.appraisals.return", "Send back to the reviewer")}
                </Button>
              ) : null}
              {can("share") ? (
                <Button type="button" disabled={busy !== null} onClick={() => void act("share")} data-testid="appraisal-share">
                  {busy === "share" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                  {tSafe("hr.appraisals.share", "Share with them")}
                </Button>
              ) : null}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A list of appraisals: the person (or the round), the step, the final score when it may be read. A row opens it. */
export function AppraisalList({ appraisals, onOpen, show, testId }: { appraisals: AppraisalView[] | null; onOpen: (id: string) => void; show: "person" | "round"; testId: string }) {
  const text = usePerformanceText();
  const { tSafe } = text;
  if (appraisals === null) return <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />;
  if (appraisals.length === 0) {
    return (
      <EmptyState
        kind="empty"
        variant="inline"
        title={tSafe("hr.appraisals.empty", "No appraisals here.")}
        description={tSafe("hr.appraisals.emptyHint", "Start a round to make one for each person.")}
      />
    );
  }
  return (
    <ul className="divide-y rounded-lg border" data-testid={testId}>
      {appraisals.map((appraisal) => (
        <li key={appraisal.id}>
          <button type="button" className={cn("hover:bg-muted/50 flex w-full flex-wrap items-center justify-between gap-2 p-3 text-start")} onClick={() => onOpen(appraisal.id)}>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{show === "person" ? appraisal.employee.name : appraisal.cycle.name}</p>
              <p className="text-muted-foreground text-xs">
                {show === "person" ? `${appraisal.employee.code}${appraisal.employee.jobTitle ? ` · ${appraisal.employee.jobTitle}` : ""}` : text.range(appraisal.cycle.fromDay, appraisal.cycle.toDay)}
                {appraisal.reviewer ? ` · ${tSafe("hr.appraisals.reviewerIs", "Reviewer: {name}", { name: appraisal.reviewer.name })}` : ""}
                {appraisal.cycle.dueDay ? ` · ${tSafe("hr.appraisals.dueOn", "Due {date}", { date: text.day(appraisal.cycle.dueDay) })}` : ""}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {!appraisal.hidden && appraisal.finalScore !== null && appraisal.finalScore !== undefined ? <span className="text-sm tabular-nums">{text.score(appraisal.finalScore)}</span> : null}
              <AppraisalStatusBadge status={appraisal.status} />
            </div>
          </button>
        </li>
      ))}
    </ul>
  );
}
