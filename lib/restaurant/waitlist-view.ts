
/**
 * CG-16 (D-463): the waitlist as the back office's Reservations and the till's floor show it. Pure: the routes answer
 * the parties in arrival order; the minutes waited are counted again here between reads.
 */

/** A waiting party as GET /api/restaurant/waitlist answers it (lib/restaurant/waitlist.ts WaitlistEntryView). */
export interface WaitlistEntry {
  id: string;
  locationId: string;
  name: string;
  phone: string | null;
  customerId: string | null;
  partySize: number;
  quotedMinutes: number | null;
  note: string | null;
  status: "waiting" | "seated" | "left" | "cancelled";
  tableId: string | null;
  tableName: string | null;
  tabId: string | null;
  createdBy: string | null;
  createdAt: string;
  seatedAt: string | null;
  leftAt: string | null;
  cancelledAt: string | null;
  updatedAt: string;
  waitedMinutes: number;
}
export type WaitlistTable = { id: string; name: string; seats: number; floorId: string; fits: boolean; bookedAt: string | null };

export const WAITLIST_FORM_LIMITS = { name: 80, phone: 30, note: 1000, partySize: { min: 1, max: 500 }, quotedMinutes: { min: 0, max: 600 } } as const;

/** Minutes waited as of `now`: from arrival until now while waiting, else as the server counted it. */
export function waitedMinutes(entry: Pick<WaitlistEntry, "status" | "createdAt" | "waitedMinutes">, now: number): number {
  if (entry.status !== "waiting") return entry.waitedMinutes;
  return Math.max(0, Math.floor((now - new Date(entry.createdAt).getTime()) / 60_000));
}

/** Waited past the wait the guests were told. */
export function overQuoted(entry: Pick<WaitlistEntry, "status" | "createdAt" | "waitedMinutes" | "quotedMinutes">, now: number): boolean {
  return entry.status === "waiting" && entry.quotedMinutes !== null && waitedMinutes(entry, now) > entry.quotedMinutes;
}

export interface WaitlistDraft {
  name: string;
  phone: string;
  partySize: number;
  quotedMinutes: string;
  note: string;
}

export const EMPTY_WAITLIST_DRAFT: WaitlistDraft = { name: "", phone: "", partySize: 2, quotedMinutes: "", note: "" };

export type WaitlistProblem = "nameRequired" | "nameTooLong" | "phoneTooLong" | "partySize" | "quoted";

/** The form's problems by field (none: it may be sent). */
export function waitlistProblems(draft: WaitlistDraft): Partial<Record<keyof WaitlistDraft, WaitlistProblem>> {
  const problems: Partial<Record<keyof WaitlistDraft, WaitlistProblem>> = {};
  const name = draft.name.trim();
  if (!name) problems.name = "nameRequired";
  else if (name.length > WAITLIST_FORM_LIMITS.name) problems.name = "nameTooLong";
  if (draft.phone.trim().length > WAITLIST_FORM_LIMITS.phone) problems.phone = "phoneTooLong";
  const { min, max } = WAITLIST_FORM_LIMITS.partySize;
  if (!Number.isInteger(draft.partySize) || draft.partySize < min || draft.partySize > max) problems.partySize = "partySize";
  if (draft.quotedMinutes.trim() !== "") {
    const quoted = Number(draft.quotedMinutes);
    if (!Number.isInteger(quoted) || quoted < WAITLIST_FORM_LIMITS.quotedMinutes.min || quoted > WAITLIST_FORM_LIMITS.quotedMinutes.max) problems.quotedMinutes = "quoted";
  }
  return problems;
}

/** `POST /restaurant/waitlist`'s body. */
export function waitlistBody(draft: WaitlistDraft, locationId: string) {
  return {
    locationId,
    name: draft.name.trim(),
    phone: draft.phone.trim() || null,
    partySize: draft.partySize,
    quotedMinutes: draft.quotedMinutes.trim() === "" ? null : Number(draft.quotedMinutes),
    note: draft.note.trim() || null,
  };
}
