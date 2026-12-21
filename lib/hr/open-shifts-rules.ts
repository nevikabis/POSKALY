import type { OpenShiftClaimStatus, OpenShiftStatus } from "@/lib/hr/hr-values";

/**
 * Open shifts (docs/HRM2_PLAN.md §4.16, Q24): a shift with nobody on it,
 * posted for the people of its branch to ask for. Pure and client-safe.
 *
 *   draft → posted → filled (every place given), or cancelled
 *   a claim: asked → assigned (a published shift is made) | declined | withdrawn
 *
 * Who may take it is decided here, from facts the service reads: still
 * employed that day, working at the branch, not on approved leave, not on
 * another shift at the same time, not having said they cannot work then,
 * and no labour-law limit crossed by taking it. The first reason found is
 * the answer; null means they may.
 */

export const OPEN_SHIFT_NEEDED_MAX = 50;
export const OPEN_SHIFT_NOTE_MAX = 500;
export const OPEN_SHIFT_LABEL_MAX = 60;

export const OPEN_SHIFT_INELIGIBLE = ["not_employed", "not_their_branch", "on_leave", "busy", "unavailable", "labour", "started"] as const;
export type OpenShiftIneligible = (typeof OPEN_SHIFT_INELIGIBLE)[number];

export interface OpenShiftEligibilityFacts {
  day: string;
  person: { status: "active" | "ended"; hireDate: string; endDate: string | null; worksAtBranch: boolean };
  onLeave: boolean;
  /** Another shift of theirs, not cancelled, sharing any moment with this one. */
  overlaps: boolean;
  /** An approved "cannot work" window this shift touches. */
  unavailable: boolean;
  /** Labour-law warnings the shift would raise for them (P35). */
  labourWarnings: number;
  /** The shift has started already. */
  started: boolean;
}

/** Why someone may not take an open shift, or null when they may. */
export function openShiftIneligible(facts: OpenShiftEligibilityFacts): OpenShiftIneligible | null {
  const { person, day } = facts;
  if (facts.started) return "started";
  if (person.status !== "active" && person.endDate === null) return "not_employed";
  if (day < person.hireDate || (person.endDate !== null && day > person.endDate)) return "not_employed";
  if (!person.worksAtBranch) return "not_their_branch";
  if (facts.onLeave) return "on_leave";
  if (facts.overlaps) return "busy";
  if (facts.unavailable) return "unavailable";
  if (facts.labourWarnings > 0) return "labour";
  return null;
}

/**
 * Whether a manager's pick goes through: they may give it to someone the
 * first-come rule would pass over for leave, availability or a labour
 * reminder (they see the reason), never to someone not employed that day or
 * already on a shift at the same time.
 */
export function managerMayAssign(reason: OpenShiftIneligible | null): boolean {
  return reason === null || reason === "on_leave" || reason === "unavailable" || reason === "labour" || reason === "not_their_branch";
}

/** The status an open shift takes once `assigned` of its `needed` places are given. */
export function statusAfterAssign(current: OpenShiftStatus, assigned: number, needed: number): OpenShiftStatus {
  if (current === "cancelled" || current === "draft") return current;
  return assigned >= needed ? "filled" : "posted";
}

/** Places still free. */
export function placesLeft(needed: number, claims: ReadonlyArray<{ status: OpenShiftClaimStatus }>): number {
  return Math.max(0, needed - claims.filter((claim) => claim.status === "assigned").length);
}

/** What someone may do with an open shift from My work. */
export function myOpenShiftActions(input: {
  status: OpenShiftStatus;
  claim: OpenShiftClaimStatus | null;
  ineligible: OpenShiftIneligible | null;
  left: number;
}): { ask: boolean; withdraw: boolean } {
  const open = input.status === "posted" && input.left > 0;
  return {
    ask: open && input.ineligible === null && (input.claim === null || input.claim === "withdrawn"),
    withdraw: input.claim === "asked" && input.status === "posted",
  };
}
