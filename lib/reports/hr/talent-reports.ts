import "server-only";

import { and, asc, eq, gte, inArray, lt, lte, ne } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as z from "zod";
import { candidateStatus, stageRole } from "@/lib/hr/recruitment-rules";
import { getDb } from "@/lib/pg/client";
import { employees, hrAppraisalCycles, hrAppraisalForms, hrAppraisals, hrCandidateEvents, hrCandidates, hrDepartments, hrJobOpenings } from "@/lib/pg/schema";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import { locationNames } from "@/lib/reports/report-names";
import type { ReportResult, ReportRow } from "@/lib/reports/report-types";
import { DEFAULT_RECRUITMENT_STAGES, normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { peopleCondition } from "@/lib/reports/hr/hr-report-data";

/**
 * Recruitment and appraisals in the HR reports (docs/HRM2_PLAN.md §4.13,
 * §4.15, §4.21): the pipeline needs `hr.manage_recruitment` and the results
 * `hr.manage_appraisals` (scores are private data) besides `reports.hr`.
 * No candidate's phone, email or CV ever leaves here: only names and counts.
 */

const DAY_MS = 86_400_000;
const average = (values: readonly number[]) => (values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : null);

// ---------------------------------------------------------------------------
// Recruitment pipeline (§4.15)

/** A stage as a cell: the six a business starts with in the reader's words, one the owner typed as typed. */
function stageCell(stage: string): { value: string; translated: boolean } {
  return (DEFAULT_RECRUITMENT_STAGES as readonly string[]).includes(stage) ? { value: `reports.values.hrStage_${stage}`, translated: true } : { value: stage, translated: false };
}

/**
 * The candidates added in the period (on the business's clock), at their
 * opening's branch (one with no opening, or an opening for the whole
 * business, only for a viewer of every branch). By stage: how many stand
 * there now and how many ever reached it, in Settings → HR's order. By
 * opening: how many are still in the running, hired and turned down. The
 * time to hire runs from being added to the move into the hired stage.
 */
export const hrRecruitmentPipeline = defineReport({
  key: "hr-recruitment-pipeline",
  params: z.object({ groupBy: z.enum(["stage", "opening"]).default("stage") }),
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const stages = normalizeHrSettings(((await getSettingsLean()) as { hr?: unknown }).hr).recruitment.stages;
    const candidates = await getDb()
      .select({
        id: hrCandidates._id,
        stage: hrCandidates.stage,
        employeeId: hrCandidates.employeeId,
        rejectedReason: hrCandidates.rejectedReason,
        erasedAt: hrCandidates.erasedAt,
        createdAt: hrCandidates.createdAt,
        openingId: hrCandidates.openingId,
        opening: hrJobOpenings.title,
        openingStatus: hrJobOpenings.status,
        headcount: hrJobOpenings.headcount,
        locationId: hrJobOpenings.locationId,
      })
      .from(hrCandidates)
      .leftJoin(hrJobOpenings, eq(hrJobOpenings._id, hrCandidates.openingId))
      .where(and(gte(hrCandidates.createdAt, start), lt(hrCandidates.createdAt, end), branchCondition(viewer.scope, input.locationId, hrJobOpenings.locationId)))
      .orderBy(asc(hrCandidates.createdAt), asc(hrCandidates._id));
    const moves = candidates.length
      ? await getDb()
          .select({ candidateId: hrCandidateEvents.candidateId, toStage: hrCandidateEvents.toStage, createdAt: hrCandidateEvents.createdAt })
          .from(hrCandidateEvents)
          .where(and(inArray(hrCandidateEvents.candidateId, candidates.map((candidate) => candidate.id)), eq(hrCandidateEvents.kind, "stage")))
          .orderBy(asc(hrCandidateEvents.createdAt))
      : [];
    const reached = new Map<string, Set<string>>();
    const hiredAt = new Map<string, Date>();
    for (const move of moves) {
      if (!move.toStage) continue;
      reached.set(move.toStage, (reached.get(move.toStage) ?? new Set()).add(move.candidateId));
      if (stageRole(move.toStage) === "hired" && !hiredAt.has(move.candidateId)) hiredAt.set(move.candidateId, move.createdAt);
    }
    const daysToHire = (candidate: (typeof candidates)[number]) => {
      const at = candidateStatus(candidate) === "hired" ? hiredAt.get(candidate.id) : undefined;
      return at ? Math.max(0, (at.getTime() - candidate.createdAt.getTime()) / DAY_MS) : null;
    };
    const hireDays = candidates.map(daysToHire).filter((days): days is number => days !== null);
    const hired = candidates.filter((candidate) => candidateStatus(candidate) === "hired").length;
    const frame = resultFrame("hr-recruitment-pipeline", input, viewer, clock);
    const notes = [{ key: "reports.notes.hrRecruitmentPipeline", values: { candidates: candidates.length, hired, days: average(hireDays) ?? 0 } }];

    if (input.params.groupBy === "stage") {
      // Settings' stages first, then any a candidate still stands in that the list no longer has.
      const order = [...stages, ...new Set(candidates.map((candidate) => candidate.stage).filter((stage) => !stages.includes(stage)))];
      const rows: ReportRow[] = order.map((stage) => {
        const now = candidates.filter((candidate) => candidate.stage === stage);
        const ever = new Set([...(reached.get(stage) ?? []), ...now.map((candidate) => candidate.id)].filter((id) => candidates.some((candidate) => candidate.id === id)));
        const cell = stageCell(stage);
        return {
          cells: { stage: cell.value, candidatesNow: now.length, candidatesReached: ever.size },
          translate: cell.translated ? ["stage"] : undefined,
          style: stages.includes(stage) ? undefined : "muted",
        };
      });
      return {
        ...frame,
        columns: [
          { key: "stage", kind: "text" },
          { key: "candidatesNow", kind: "number" },
          { key: "candidatesReached", kind: "number" },
        ],
        rows,
        totals: rows.length ? { candidatesNow: candidates.length } : null,
        notes,
        totalRows: rows.length,
      };
    }

    const branches = await locationNames(candidates.map((candidate) => candidate.locationId));
    type Opening = { first: (typeof candidates)[number]; count: number; active: number; hired: number; rejected: number; days: number[] };
    const openings = new Map<string, Opening>();
    for (const candidate of candidates) {
      const key = candidate.openingId ?? "";
      const opening = openings.get(key) ?? { first: candidate, count: 0, active: 0, hired: 0, rejected: 0, days: [] };
      opening.count += 1;
      opening[candidateStatus(candidate)] += 1;
      const days = daysToHire(candidate);
      if (days !== null) opening.days.push(days);
      openings.set(key, opening);
    }
    const rows: ReportRow[] = [...openings.entries()]
      .sort(([a, x], [b, y]) => (a === "" ? 1 : 0) - (b === "" ? 1 : 0) || (x.first.opening ?? "").localeCompare(y.first.opening ?? ""))
      .map(([key, { first, ...counts }]) => ({
        cells: {
          opening: key === "" ? "reports.values.noOpening" : (first.opening ?? ""),
          branch: first.locationId ? (branches.get(first.locationId) ?? "") : "",
          status: key === "" || !first.openingStatus ? "" : `reports.values.hrOpening_${first.openingStatus}`,
          headcount: key === "" ? null : first.headcount,
          candidates: counts.count,
          candidatesActive: counts.active,
          candidatesHired: counts.hired,
          candidatesRejected: counts.rejected,
          daysToHire: average(counts.days),
        },
        translate: key === "" ? ["opening"] : ["status"],
        style: key === "" ? "muted" : undefined,
      }));
    const sum = (field: "count" | "active" | "hired" | "rejected") => [...openings.values()].reduce((total, opening) => total + opening[field], 0);
    return {
      ...frame,
      columns: [
        { key: "opening", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "status", kind: "text" },
        { key: "headcount", kind: "number" },
        { key: "candidates", kind: "number" },
        { key: "candidatesActive", kind: "number" },
        { key: "candidatesHired", kind: "number" },
        { key: "candidatesRejected", kind: "number" },
        { key: "daysToHire", kind: "number" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length
        ? { candidates: sum("count"), candidatesActive: sum("active"), candidatesHired: sum("hired"), candidatesRejected: sum("rejected"), daysToHire: average(hireDays) }
        : null,
      notes,
      totalRows: rows.length,
    };
  },
});

// ---------------------------------------------------------------------------
// Appraisal results (§4.13)

const reviewers = alias(employees, "reviewers");

/**
 * The appraisals of the rounds whose period ends in the period (a draft round
 * has none yet), for the people the viewer may see: each person's final
 * score out of the form's scale and the raise its band suggests, or each
 * round's average. A score is there once the manager has scored.
 */
export const hrAppraisalResults = defineReport({
  key: "hr-appraisal-results",
  params: z.object({ groupBy: z.enum(["employee", "cycle"]).default("employee") }),
  run: async (input, viewer, clock): Promise<ReportResult> => {
    const { from, to } = input.period!;
    const appraisals = await getDb()
      .select({
        cycleId: hrAppraisalCycles._id,
        cycle: hrAppraisalCycles.name,
        fromDay: hrAppraisalCycles.fromDay,
        toDay: hrAppraisalCycles.toDay,
        cycleStatus: hrAppraisalCycles.status,
        scaleMax: hrAppraisalForms.scaleMax,
        employeeId: employees._id,
        name: employees.name,
        code: employees.code,
        department: hrDepartments.name,
        reviewer: reviewers.name,
        status: hrAppraisals.status,
        finalScore: hrAppraisals.finalScore,
        suggestedPercent: hrAppraisals.suggestedPercent,
      })
      .from(hrAppraisals)
      .innerJoin(hrAppraisalCycles, eq(hrAppraisalCycles._id, hrAppraisals.cycleId))
      .innerJoin(hrAppraisalForms, eq(hrAppraisalForms._id, hrAppraisalCycles.formId))
      .innerJoin(employees, eq(employees._id, hrAppraisals.employeeId))
      .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
      .leftJoin(reviewers, eq(reviewers._id, hrAppraisals.reviewerEmployeeId))
      .where(and(ne(hrAppraisalCycles.status, "draft"), gte(hrAppraisalCycles.toDay, from), lte(hrAppraisalCycles.toDay, to), peopleCondition(viewer, input.locationId)))
      .orderBy(asc(hrAppraisalCycles.toDay), asc(hrAppraisalCycles.name), asc(hrAppraisalCycles._id), asc(employees.name), asc(employees.code));
    const frame = resultFrame("hr-appraisal-results", input, viewer, clock);
    const notes = [{ key: "reports.notes.hrAppraisalResults" }];
    const score = (value: number | null) => (value === null ? null : Math.round(value * 100) / 100);

    if (input.params.groupBy === "employee") {
      const rows: ReportRow[] = appraisals.map((row) => ({
        cells: {
          cycle: row.cycle,
          employee: row.name,
          employeeCode: row.code,
          department: row.department ?? "",
          reviewer: row.reviewer ?? "",
          status: `reports.values.hrAppraisal_${row.status}`,
          finalScore: score(row.finalScore),
          scoreOutOf: row.scaleMax,
          suggestedPercent: row.suggestedPercent,
        },
        translate: ["status"],
        href: `/hr/employees/${row.employeeId}`,
      }));
      return {
        ...frame,
        columns: [
          { key: "cycle", kind: "text" },
          { key: "employee", kind: "text" },
          { key: "employeeCode", kind: "text" },
          { key: "department", kind: "text" },
          { key: "reviewer", kind: "text" },
          { key: "status", kind: "text" },
          { key: "finalScore", kind: "number" },
          { key: "scoreOutOf", kind: "number" },
          { key: "suggestedPercent", kind: "percent" },
        ],
        rows: rows.slice(0, input.limit),
        totals: null,
        notes,
        totalRows: rows.length,
      };
    }

    const cycles = new Map<string, { first: (typeof appraisals)[number]; people: number; scores: number[]; percents: number[] }>();
    for (const row of appraisals) {
      const cycle = cycles.get(row.cycleId) ?? { first: row, people: 0, scores: [], percents: [] };
      cycle.people += 1;
      if (row.finalScore !== null) cycle.scores.push(row.finalScore);
      if (row.suggestedPercent !== null) cycle.percents.push(row.suggestedPercent);
      cycles.set(row.cycleId, cycle);
    }
    const mean = (values: readonly number[]) => (values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100 : null);
    const rows: ReportRow[] = [...cycles.values()].map(({ first, people, scores, percents }) => ({
      cells: {
        cycle: first.cycle,
        periodStart: first.fromDay,
        periodEnd: first.toDay,
        status: `reports.values.hrCycle_${first.cycleStatus}`,
        people,
        scored: scores.length,
        averageScore: mean(scores),
        scoreOutOf: first.scaleMax,
        suggestedPercent: mean(percents),
      },
      translate: ["status"],
    }));
    return {
      ...frame,
      columns: [
        { key: "cycle", kind: "text" },
        { key: "periodStart", kind: "day" },
        { key: "periodEnd", kind: "day" },
        { key: "status", kind: "text" },
        { key: "people", kind: "number" },
        { key: "scored", kind: "number" },
        { key: "averageScore", kind: "number" },
        { key: "scoreOutOf", kind: "number" },
        { key: "suggestedPercent", kind: "percent" },
      ],
      rows: rows.slice(0, input.limit),
      totals: rows.length ? { people: appraisals.length, scored: appraisals.filter((row) => row.finalScore !== null).length } : null,
      notes,
      totalRows: rows.length,
    };
  },
});
