import type { AppraisalCriterion, AppraisalCycleStatus, AppraisalScores, AppraisalStatus } from "@/lib/hr/hr-values";
import type { HrAppraisalBand } from "@/lib/settings/sections/hr";

/**
 * Appraisals (docs/HRM2_PLAN.md §4.13), pure: what a form must hold, the
 * weighted final score, the band it suggests, who may take which step, and
 * what each viewer may read. lib/hr/appraisals.ts writes; the screens and the
 * tests read the same rules.
 *
 * Client-safe.
 */

export const APPRAISAL_NAME_MAX = 120;
export const APPRAISAL_COMMENT_MAX = 4000;
export const APPRAISAL_CRITERIA_MAX = 20;
export const CRITERION_NAME_MAX = 80;
export const CRITERION_DESCRIPTION_MAX = 500;
/** The weights of a form add up to this. */
export const WEIGHT_TOTAL = 100;

// ---------------------------------------------------------------------------
// The form

export type FormProblem = "no_criteria" | "too_many" | "blank_name" | "duplicate_name" | "bad_weight" | "weights_total";

/** Why a form's criteria cannot be used, or null: at least one, names unique, each weight above 0, all adding up to 100. */
export function criteriaProblem(criteria: readonly AppraisalCriterion[]): FormProblem | null {
  if (criteria.length === 0) return "no_criteria";
  if (criteria.length > APPRAISAL_CRITERIA_MAX) return "too_many";
  const names = new Set<string>();
  for (const criterion of criteria) {
    const name = criterion.name.trim().toLowerCase();
    if (!name) return "blank_name";
    if (names.has(name)) return "duplicate_name";
    names.add(name);
    if (!Number.isFinite(criterion.weight) || criterion.weight <= 0 || criterion.weight > WEIGHT_TOTAL) return "bad_weight";
  }
  return Math.abs(weightTotal(criteria) - WEIGHT_TOTAL) < 0.001 ? null : "weights_total";
}

/** The weights added up, to two places (what the form editor shows as it is typed). */
export function weightTotal(criteria: readonly Pick<AppraisalCriterion, "weight">[]): number {
  return Math.round(criteria.reduce((sum, criterion) => sum + (Number.isFinite(criterion.weight) ? criterion.weight : 0), 0) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Scores

export type ScoresProblem = "missing" | "out_of_range" | "unknown";

/**
 * Why a set of scores cannot be sent, or null. `complete` asks for every
 * criterion (a step sent on); without it a saved draft may leave some out.
 * Each score is a whole number from 1 to the form's scale.
 */
export function scoresProblem(criteria: readonly AppraisalCriterion[], scores: AppraisalScores, scaleMax: number, complete = true): ScoresProblem | null {
  const names = new Set(criteria.map((criterion) => criterion.name));
  for (const [name, score] of Object.entries(scores)) {
    if (!names.has(name)) return "unknown";
    if (!Number.isInteger(score) || score < 1 || score > scaleMax) return "out_of_range";
  }
  if (complete && criteria.some((criterion) => scores[criterion.name] === undefined)) return "missing";
  return null;
}

/**
 * The final score out of 100: each criterion's score as a share of the
 * scale, by its weight. Weights adding up to 100, every score at the top of
 * the scale gives 100. Null until every criterion is scored. Two places.
 */
export function weightedScore(criteria: readonly AppraisalCriterion[], scores: AppraisalScores, scaleMax: number): number | null {
  if (criteria.length === 0 || scaleMax <= 0) return null;
  let total = 0;
  let weights = 0;
  for (const criterion of criteria) {
    const score = scores[criterion.name];
    if (score === undefined || !Number.isFinite(score)) return null;
    total += criterion.weight * (score / scaleMax);
    weights += criterion.weight;
  }
  if (weights <= 0) return null;
  // Weights that do not add up to 100 (an old form) are scaled to it.
  return Math.round(((total * WEIGHT_TOTAL) / weights) * 100) / 100;
}

/** The raise a final score suggests: the band with the highest minimum it reaches; null when it reaches none. */
export function bandPercent(bands: readonly HrAppraisalBand[], score: number | null): number | null {
  if (score === null) return null;
  let found: HrAppraisalBand | null = null;
  for (const band of bands) if (score >= band.min && (found === null || band.min >= found.min)) found = band;
  return found ? found.percent : null;
}

// ---------------------------------------------------------------------------
// The steps (§4.13): their own review → the manager → HR → shared → "I have read it"

/** Where a new appraisal starts: their own review when the round asks for one, else the manager's. */
export function firstStatus(selfReview: boolean): AppraisalStatus {
  return selfReview ? "self" : "manager";
}

export const APPRAISAL_ACTIONS = ["self", "skipSelf", "save", "submit", "share", "return", "reviewer", "acknowledge"] as const;
export type AppraisalAction = (typeof APPRAISAL_ACTIONS)[number];

/** Who the viewer is to one appraisal. */
export interface AppraisalRole {
  /** The person appraised. */
  subject: boolean;
  /** The reviewer named on it. */
  reviewer: boolean;
  /** Holds `hr.manage_appraisals`. */
  manage: boolean;
}

export type StepProblem = "cycle_not_open" | "wrong_step" | "own" | "not_allowed";

/** The step each action is taken from. */
const FROM: Record<AppraisalAction, readonly AppraisalStatus[]> = {
  self: ["self"],
  skipSelf: ["self"],
  save: ["manager"],
  submit: ["manager"],
  share: ["hr"],
  return: ["hr"],
  reviewer: ["self", "manager"],
  acknowledge: ["shared"],
};

/**
 * Why the viewer may not take this action now, or null. Only the person
 * writes their own review and says they have read the result; nobody takes
 * the manager's or HR's step on their own appraisal, whatever they hold
 * (§4.3's "not your own"); the reviewer and HR take the manager's, HR alone
 * shares, sends back or names the reviewer. Everything but "I have read it"
 * waits for an open round.
 */
export function stepProblem(action: AppraisalAction, status: AppraisalStatus, role: AppraisalRole, cycleStatus: AppraisalCycleStatus): StepProblem | null {
  if (action !== "acknowledge" && cycleStatus !== "open") return "cycle_not_open";
  if (action === "self" || action === "acknowledge") {
    if (!role.subject) return "not_allowed";
  } else {
    if (role.subject) return "own";
    const allowed = action === "skipSelf" || action === "save" || action === "submit" ? role.reviewer || role.manage : role.manage;
    if (!allowed) return "not_allowed";
  }
  return FROM[action].includes(status) ? null : "wrong_step";
}

/** The step after an action. */
export function statusAfter(action: AppraisalAction, status: AppraisalStatus): AppraisalStatus {
  switch (action) {
    case "self":
    case "skipSelf":
      return "manager";
    case "submit":
      return "hr";
    case "share":
      return "shared";
    case "return":
      return "manager";
    case "acknowledge":
      return "acknowledged";
    default:
      return status;
  }
}

/** The steps a viewer may take now, for the screens' buttons (the server checks again). */
export function actionsFor(status: AppraisalStatus, role: AppraisalRole, cycleStatus: AppraisalCycleStatus): AppraisalAction[] {
  return APPRAISAL_ACTIONS.filter((action) => stepProblem(action, status, role, cycleStatus) === null);
}

// ---------------------------------------------------------------------------
// Who reads what (§4.13: ratings and comments are private)

export interface AppraisalSight {
  /** The person's own review (scores and comment). */
  self: boolean;
  /** The manager's scores, comment, the final score and the suggested raise. */
  result: boolean;
}

/**
 * What a viewer may read of one appraisal. The person reads their own review
 * always, and the result once it is shared with them, whatever keys they
 * hold. HR (`hr.manage_appraisals`), the reviewer, and whoever sees the
 * private tier (`hr.view_private`) read everything; anyone else sees only
 * where it stands.
 */
export function appraisalSight(role: AppraisalRole & { viewPrivate: boolean }, status: AppraisalStatus): AppraisalSight {
  if (role.subject) return { self: true, result: status === "shared" || status === "acknowledged" };
  if (role.manage || role.reviewer || role.viewPrivate) return { self: status !== "self", result: true };
  return { self: false, result: false };
}

/** A round's dates make sense: the end not before the start, the due day not before the start. */
export function cycleDatesProblem(input: { fromDay: string; toDay: string; dueDay?: string | null }): "to_before_from" | "due_before_from" | null {
  if (input.toDay < input.fromDay) return "to_before_from";
  if (input.dueDay && input.dueDay < input.fromDay) return "due_before_from";
  return null;
}
