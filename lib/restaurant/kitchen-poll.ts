import type { KitchenTicket } from "./kitchen-board";

/**
 * D6 (docs/port-v1.1/PLAN.md) and UI spec S5: Posmic's kitchen display is pushed by a stream; this app's screens ask the
 * branch's change counter (`GET /api/restaurant/changes`) every few seconds and read the board again only when the
 * counter moved. Pure: the hook (hooks/use-branch-changes.ts) feeds it each answer and the display reads what it says.
 */

/** How often the counter is asked while the page is shown. */
export const BRANCH_POLL_MS = 4_000;

/** An ask that gets no answer by then is given up and counts as a failed poll (a hung connection is not "live"). */
export const POLL_TIMEOUT_MS = 6_000;

/** A read of the whole board gets longer (up to five pages), but not for ever. */
export const READ_TIMEOUT_MS = 15_000;

/** Failed polls in a row after which a screen says it is not live (about 8 s at the poll's rhythm). */
export const NOT_LIVE_AFTER_FAILED_POLLS = 2;

/** What the poll remembers: the counter last seen (null before the first answer) and the failures since the last answer. */
export interface PollState {
  seq: number | null;
  failures: number;
}

export const FIRST_POLL: PollState = { seq: null, failures: 0 };

/** One poll's answer: the counter, or null when the call failed. */
export type PollAnswer = { seq: number } | null;

export interface PollStep {
  state: PollState;
  /** The board is to be read again: the counter moved, or this is the first answer (the first read follows the baseline, so a change in between is never missed). */
  changed: boolean;
  /** Fewer than two failed polls in a row. A screen that has not been asked yet counts as live. */
  live: boolean;
}

export function pollStep(state: PollState, answer: PollAnswer): PollStep {
  if (answer === null) {
    const failures = state.failures + 1;
    return { state: { seq: state.seq, failures }, changed: false, live: failures < NOT_LIVE_AFTER_FAILED_POLLS };
  }
  return { state: { seq: answer.seq, failures: 0 }, changed: answer.seq !== state.seq, live: true };
}

/**
 * The tickets on `next` the screen has not seen before and that wait for the kitchen: what a new-ticket chime is for. A
 * ticket another screen already started is still new to this one, but nothing is waiting on it, so it does not chime.
 */
export function newTicketsOf(known: ReadonlySet<string>, next: readonly KitchenTicket[]): KitchenTicket[] {
  return next.filter((ticket) => !known.has(ticket.id) && ticket.status === "new");
}
