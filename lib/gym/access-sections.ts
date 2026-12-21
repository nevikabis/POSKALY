/**
 * BT Wave 2 G2 Gym & Club (D-782): Customers → Gate and attendance, a page per tab (`/gym/access` is the desk,
 * `/gym/access/<section>` the rest), each a page file of its own; the type-only feature `gym.access` gates every one
 * (PAGE_FEATURES). The wire's shapes of `/api/gym/access/*` and `/api/gym/cards/*` (packages/contracts/src/routes/gym-access.ts).
 */
export const ACCESS_SECTIONS = ["desk", "entries", "facilities", "lockers", "equipment", "reports", "setup"] as const;
export type AccessSection = (typeof ACCESS_SECTIONS)[number];

/** The section's address under `/gym/access` ("" for the desk). */
export const accessPath = (section: AccessSection): string => (section === "desk" ? "/gym/access" : `/gym/access/${section}`);

export const ACCESS_READ_KEYS = ["gym.view", "gym.members", "gym.money", "gym.fitness", "gym.club", "gym.committee", "gym.gate", "gym.override", "gym.lockers", "gym.facilities"] as const;

export interface AccessCan {
  gate: boolean;
  override: boolean;
  lockers: boolean;
  facilities: boolean;
  money: boolean;
  members: boolean;
}

export type AccessReason =
  | "ok"
  | "override"
  | "guest"
  | "repeat"
  | "exit"
  | "unknown_credential"
  | "card_inactive"
  | "not_member"
  | "suspended"
  | "left"
  | "no_membership"
  | "expired"
  | "paused"
  | "not_started"
  | "overdue"
  | "wrong_day"
  | "outside_hours"
  | "wrong_branch"
  | "facility_not_in_plan"
  | "facility_closed"
  | "facility_full"
  | "daily_limit"
  | "guest_unpaid"
  | "guest_used"
  | "guest_wrong_day"
  | "guest_wrong_branch"
  | "guest_cancelled";

export interface GatePerson {
  customerId: string;
  name: string;
  memberNo: string | null;
  photoUrl: string | null;
}

export interface GateAnswer {
  eventId: string;
  open: boolean;
  decision: "allowed" | "denied";
  reason: AccessReason;
  message: string;
  direction: "in" | "out";
  person: GatePerson | null;
  guestName: string | null;
  membership: { id: string; planName: string | null; endsOn: string | null } | null;
  /** Gym & Club fixes (C13). */
  package?: { id: string; name: string; visitsLeft: number; endsOn: string | null } | null;
  visitId: string | null;
  repeat: boolean;
  occurredAt: string;
}

export interface AccessPreview {
  credential: { kind: string; found: boolean; problem: string | null };
  person: GatePerson | null;
  verdict: { allowed: boolean; reason: AccessReason; message: string; membershipId: string | null; planName: string | null; endsOn: string | null; packageId?: string | null; visitsLeft?: number | null };
}

export interface Entry {
  id: string;
  occurredAt: string;
  receivedAt: string;
  locationName: string | null;
  facilityName: string | null;
  source: "gate" | "desk" | "override" | "offline";
  direction: "in" | "out";
  decision: "allowed" | "denied";
  reason: AccessReason;
  message: string;
  credentialKind: string;
  credentialText: string | null;
  customer: { id: string; name: string } | null;
  overrideReason: string | null;
  late: boolean;
  mismatch: boolean;
  note: string | null;
}

export interface Visit {
  id: string;
  customer: { id: string; name: string } | null;
  memberNo: string | null;
  visitorName: string | null;
  facilityName: string | null;
  checkedInAt: string;
  checkedOutAt: string | null;
  status: "open" | "closed" | "auto_closed";
  minutes: number | null;
}

export interface Facility {
  id: string;
  name: string;
  kind: string;
  locationId: string;
  locationName: string | null;
  capacity: number | null;
  days: number[];
  opensTime: string;
  closesTime: string;
  note: string | null;
  status: "active" | "closed" | "removed";
  equipment: number;
  lockers: number;
  insideNow: number;
}

export interface LockerAssignment {
  id: string;
  lockerId: string;
  lockerNumber: string;
  holder: "member" | "day";
  customer: { id: string; name: string } | null;
  dayName: string | null;
  startsAt: string;
  untilOn: string | null;
  keyNo: string | null;
  code: string | null;
  deposit: { id: string; amount: string; status: string } | null;
  status: "active" | "released";
  overdue: boolean;
}

export interface Locker {
  id: string;
  number: string;
  locationId: string;
  locationName: string | null;
  facilityName: string | null;
  lock: "key" | "code" | "card";
  status: "available" | "out_of_order" | "removed";
  current: LockerAssignment | null;
}

export interface Equipment {
  id: string;
  number: string;
  name: string;
  locationName: string | null;
  openTickets: number;
  downNow: boolean;
  nextDueDay: string | null;
  facilityId: string | null;
  facilityName: string | null;
  /** BT Wave 3 G3 (D-786): the machine's active warranty, or null. */
  warranty: { provider: string; endsOn: string; underWarranty: boolean } | null;
}

export interface Gate {
  deviceId: string;
  name: string;
  status: "pending" | "paired" | "revoked";
  locationName: string | null;
  facilityId: string | null;
  facilityName: string | null;
  direction: "in" | "out" | "both";
  openMs: number;
  lastSeenAt: string | null;
}

export interface AccessSettings {
  denyOnDue: boolean;
  dueAllowance: string;
  graceDays: number;
  repeatScanSeconds: number;
  lateAfterMinutes: number;
  autoCloseHours: number;
}

export interface PlanAccess {
  planId: string;
  planName: string;
  saved: boolean;
  days: number[];
  windows: { start: string; end: string }[];
  locationIds: string[];
  allFacilities: boolean;
  facilityIds: string[];
  visitsPerDay: number | null;
}

export interface MemberCard {
  id: string;
  code: string;
  status: "active" | "replaced" | "lost" | "retired";
  subjectLabel: string | null;
  prints: number;
  issuedAt: string;
}

/** A refusal's tone for a badge: closed by a rule (warning) or not known at all (danger). */
export function reasonTone(reason: AccessReason, open: boolean): "success" | "warning" | "danger" | "neutral" {
  if (open) return reason === "override" ? "warning" : "success";
  return reason === "unknown_credential" || reason === "card_inactive" || reason === "suspended" || reason === "left" ? "danger" : "warning";
}

/** "HH:MM" of an instant in the browser's zone. */
export function clock(instant: string | null): string {
  if (!instant) return "";
  const date = new Date(instant);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
