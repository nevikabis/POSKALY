import { DEFAULT_RECRUITMENT_STAGES } from "@/lib/settings/sections/hr";

/**
 * The rules of recruitment (docs/HRM2_PLAN.md §4.15, E4, Q23), pure and
 * client-safe: what a stage means, how the board groups candidates, how two
 * phone numbers or emails are matched for the duplicate warning, how an
 * interview's scores add up, and when a rejected candidate's details are due
 * to be erased.
 *
 * Stages are Settings → HR's list of words. The six posify starts with are
 * keys the screens translate ("applied", …); a stage the owner typed shows as
 * typed. Two of the starting keys mean something: "hired" is where a hire
 * lands, "rejected" where a rejection lands, when the list still holds them.
 * Hired and rejected are also kept on the candidate itself (`employee_id`,
 * `rejected_reason`), so renaming a stage never loses either.
 */

export const CANDIDATE_NAME_MAX = 120;
export const CANDIDATE_PHONE_MAX = 40;
export const CANDIDATE_EMAIL_MAX = 160;
export const CANDIDATE_SOURCE_MAX = 80;
export const CANDIDATE_NOTE_MAX = 2000;
export const REJECT_REASON_MAX = 500;
export const OPENING_TITLE_MAX = 120;
export const OPENING_DESCRIPTION_MAX = 4000;
/** Interview criteria scored at most, and the highest score on a free scale. */
export const INTERVIEW_CRITERIA_MAX = 20;
export const INTERVIEW_CRITERION_MAX = 80;
export const FREE_SCALE_MAX = 5;

export const HIRED_STAGE = "hired";
export const REJECTED_STAGE = "rejected";

export type DefaultStage = (typeof DEFAULT_RECRUITMENT_STAGES)[number];

/** Whether a stage is one of posify's starting keys (the screens translate it). */
export function isDefaultStage(stage: string): stage is DefaultStage {
  return (DEFAULT_RECRUITMENT_STAGES as readonly string[]).includes(stage);
}

/** What a stage means: a hire, a rejection, or a step on the way. */
export function stageRole(stage: string): "hired" | "rejected" | null {
  const lower = stage.toLowerCase();
  return lower === HIRED_STAGE ? "hired" : lower === REJECTED_STAGE ? "rejected" : null;
}

/** The stage of the list that means "hired" or "rejected", if the list keeps one. */
export function stageOfRole(stages: readonly string[], role: "hired" | "rejected"): string | null {
  return stages.find((stage) => stageRole(stage) === role) ?? null;
}

/** The first stage a new candidate is put in: the list's first step that is neither a hire nor a rejection. */
export function firstStage(stages: readonly string[]): string {
  return stages.find((stage) => stageRole(stage) === null) ?? stages[0] ?? DEFAULT_RECRUITMENT_STAGES[0];
}

/** A candidate as far as where they stand: their stage, and whether they were hired or rejected. */
export interface CandidateStanding {
  stage: string;
  employeeId: string | null;
  rejectedReason: string | null;
  erasedAt?: Date | string | null;
}

export type CandidateStatus = "active" | "hired" | "rejected";

/** Hired, rejected, or still in the running. A candidate erased after a rejection stays rejected (the reason went with the rest). */
export function candidateStatus(candidate: CandidateStanding): CandidateStatus {
  if (candidate.employeeId) return "hired";
  if (candidate.rejectedReason || candidate.erasedAt) return "rejected";
  return "active";
}

/**
 * Why a move to another stage is refused, or null when it may happen. A hire
 * goes through "Hire" (it makes the HR file) and a rejection through "Reject"
 * (it takes a reason), never by moving the card; someone hired stays hired;
 * an erased candidate is only a name. Moving a rejected candidate to a step
 * takes them back into the running.
 */
export type MoveProblem = "same" | "unknown_stage" | "hired" | "erased" | "use_hire" | "use_reject";

export function moveProblem(candidate: CandidateStanding, to: string, stages: readonly string[]): MoveProblem | null {
  if (candidate.erasedAt) return "erased";
  if (candidate.employeeId) return "hired";
  if (!stages.includes(to)) return "unknown_stage";
  const role = stageRole(to);
  if (role === "hired") return "use_hire";
  if (role === "rejected") return "use_reject";
  if (to === candidate.stage && !candidate.rejectedReason) return "same";
  return null;
}

/**
 * The board's columns: the stages in their order, then one for candidates
 * whose stage is no longer in the list (renamed or removed in Settings), so
 * nobody drops off the board. Candidates keep the order they are given.
 */
export interface BoardColumn<T> {
  stage: string;
  /** Not a stage of the list: the candidates left behind by a rename. */
  orphan: boolean;
  candidates: T[];
}

export function boardColumns<T extends { stage: string }>(stages: readonly string[], candidates: readonly T[]): BoardColumn<T>[] {
  const columns: BoardColumn<T>[] = stages.map((stage) => ({ stage, orphan: false, candidates: [] }));
  const byStage = new Map(columns.map((column) => [column.stage, column]));
  const orphans: T[] = [];
  for (const candidate of candidates) {
    const column = byStage.get(candidate.stage);
    if (column) column.candidates.push(candidate);
    else orphans.push(candidate);
  }
  return orphans.length > 0 ? [...columns, { stage: "", orphan: true, candidates: orphans }] : columns;
}

/**
 * A phone number as the duplicate warning compares it: its digits, the last
 * ten of them, so "+880 1711-000000" and "01711000000" match. Fewer than six
 * digits is no number to match on.
 */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  if (digits.length < 6) return null;
  return digits.slice(-10);
}

export function emailKey(email: string | null | undefined): string | null {
  const value = (email ?? "").trim().toLowerCase();
  return value.includes("@") ? value : null;
}

/** One criterion of an interview: its name, and its weight when a form gives one. */
export interface InterviewCriterion {
  name: string;
  weight?: number;
}

/**
 * An interview's overall score on its scale, two decimals: the weighted
 * average of the criteria scored when every one has a weight (a form's), or
 * the plain average. Null when nothing was scored.
 */
export function interviewScore(scores: Readonly<Record<string, number>>, criteria: readonly InterviewCriterion[] = []): number | null {
  const entries = Object.entries(scores).filter(([, value]) => Number.isFinite(value));
  if (entries.length === 0) return null;
  const weights = new Map(criteria.map((criterion) => [criterion.name, criterion.weight ?? 0]));
  const weighted = entries.every(([name]) => (weights.get(name) ?? 0) > 0);
  const round = (value: number) => Math.round(value * 100) / 100;
  if (weighted) {
    const total = entries.reduce((sum, [name]) => sum + weights.get(name)!, 0);
    return round(entries.reduce((sum, [name, value]) => sum + value * weights.get(name)!, 0) / total);
  }
  return round(entries.reduce((sum, [, value]) => sum + value, 0) / entries.length);
}

/** Why an interview's scores are refused, or null: a score off the scale, too many criteria, a nameless one. */
export function scoresProblem(scores: Readonly<Record<string, number>>, scaleMax: number): string | null {
  const entries = Object.entries(scores);
  if (entries.length > INTERVIEW_CRITERIA_MAX) return `Score at most ${INTERVIEW_CRITERIA_MAX} criteria`;
  for (const [name, value] of entries) {
    if (!name.trim() || name.length > INTERVIEW_CRITERION_MAX) return "Name every criterion";
    if (!Number.isInteger(value) || value < 1 || value > scaleMax) return `Score each criterion from 1 to ${scaleMax}`;
  }
  return null;
}

/** The day a number of whole months after another (31 January + 1 month = the last day of February). */
export function addMonths(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date, last));
  return target.toISOString().slice(0, 10);
}

/**
 * Whether a rejected candidate's details are due to go (Q23): rejected and
 * never hired, not erased yet, and rejected at least `eraseAfterMonths` whole
 * months before today. Never while the setting is empty.
 */
export function isCandidateEraseDue(
  candidate: CandidateStanding & { rejectedOn: string | null },
  eraseAfterMonths: number | null,
  today: string,
): boolean {
  if (eraseAfterMonths === null || candidate.erasedAt || candidate.employeeId || !candidate.rejectedReason || !candidate.rejectedOn) return false;
  return addMonths(candidate.rejectedOn, eraseAfterMonths) <= today;
}

/**
 * An offer letter made for a candidate is kept on their history as a note
 * beginning with this mark, followed by the letter's title; the screens show
 * it as "Offer letter made" in the reader's language.
 */
export const OFFER_NOTE_MARK = "[offer] ";

export function offerNoteTitle(note: string | null | undefined): string | null {
  return note?.startsWith(OFFER_NOTE_MARK) ? note.slice(OFFER_NOTE_MARK.length) : null;
}
