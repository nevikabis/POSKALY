import { and, desc, eq, gte, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { newId } from "@/lib/ids";
import {
  customerPackages,
  customers,
  gymAccessEvents,
  gymFacilities,
  gymGroupMembers,
  gymGuestPasses,
  gymMemberGroups,
  gymMembers,
  gymVisits,
  locations,
  memberships,
  packageRedemptions,
  type GymAccessDecision,
  type GymAccessDirection,
  type GymAccessReason,
  type GymAccessSource,
  type GymCredentialKind,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { NotFoundError, uniqueViolationConstraint } from "../../api/errors";
import { businessDay, businessMinuteOfDay, dayStart, resolveTimeZone } from "../../dates/business-time";
import { isValidId } from "../../ids";
import { getSettingsLean } from "../../settings/settings-store";
import { actorId, clean, failIf, idOrNotFound, isDay, optionalId, problemsBag, READ_ACCESS, requireAny, requireBranch, WRITE_GATE, WRITE_OVERRIDE, type GymViewer } from "../gym-access";
import { credentialTextFor, decideAccess, decideGuestPass, packageVerdict, planOfflineBatch, REASON_MESSAGES, staleVisitCloseAt, visitStep, type AccessVerdict, type FacilityFact, type HoldingFact, type OfflineEventInput, type PackagePassFact } from "./access-rules";
import { packageAfterChange, recordHoldingEvent } from "../../memberships/holding-store";
import { useRevenue } from "../../memberships/membership-rules";
import { accessSettingsOf, rulesOfPlans, type AccessSettingsView } from "./access-settings";
import { resolveCredential, type ResolvedCredential } from "./credentials";

/**
 * BT Wave 2 G2 Gym & Club (D-782): the gate. Every decision, wherever it is made (a paired gate device, the desk, an
 * override, a device's offline batch), goes through {@link admit} in one transaction: the facts are read (the member record,
 * the person's holdings and shared holdings, their plans' access, what the customer owes, the facility and who is inside,
 * today's visits), `decideAccess` (access-rules.ts) answers, one row is appended to the entry log (`gym_access_events`,
 * never updated) and the visit is opened or closed (`gym_visits`, one open visit per person per place under a unique
 * index, so two gates reading the same card at once make one visit).
 *
 * - A second scan within the settings' repeat window is the same entry (`repeat`: the door opens, no second visit); an open
 *   visit older than that is closed and a new one opened (a member back in the evening at an entry-only gate). A visit open
 *   longer than the auto-close hours is closed by itself (`auto_closed`) at the next read of that person, or by
 *   {@link closeStaleVisits}.
 * - A desk's retry with the same request key, and a device's resend of the same event id, answer the event already written.
 * - An offline batch is deduplicated by the device's event id (in the batch and against the log), written oldest first with
 *   the device's own decision (what the door did), the server's reason, `late` when it arrived after the late minutes and
 *   `mismatch` when the server would have decided otherwise; an entry for someone already inside is `repeat`, never a second
 *   visit.
 * - A manual override (`gym.override`) opens for a person the gate refused, or a named visitor, with its reason; the
 *   refusal the gate would have given is kept in the row's note.
 */

export interface GatePlace {
  locationId: string;
  facilityId: string | null;
  deviceId: string | null;
}

/** A paired gate device as the gate routes see it (gate-devices.ts reads it from the device token). */
export interface GateDeviceContext {
  deviceId: string;
  name: string;
  locationId: string;
  facilityId: string | null;
  direction: "in" | "out" | "both";
  openMs: number;
}

export interface GatePerson {
  customerId: string;
  name: string;
  memberNo: string | null;
  photoUrl: string | null;
}

export interface GateAnswer {
  eventId: string;
  /** The hardware acts on this: open the door or keep it shut. */
  open: boolean;
  decision: GymAccessDecision;
  reason: GymAccessReason;
  message: string;
  direction: GymAccessDirection;
  person: GatePerson | null;
  guestName: string | null;
  membership: { id: string; planName: string | null; endsOn: string | null } | null;
  /** Gym & Club fixes (C13): the person's visit pack or day pass, with the visits left now (null: none). */
  package: { id: string; name: string; visitsLeft: number; endsOn: string | null } | null;
  visitId: string | null;
  repeat: boolean;
  late: boolean;
  mismatch: boolean;
  /** The relay pulse for a device's door (null at the desk). */
  openMs: number | null;
  occurredAt: string;
}

interface AdmitInput {
  place: GatePlace;
  at: Date;
  direction: GymAccessDirection;
  source: GymAccessSource;
  credential: ResolvedCredential;
  visitorName?: string | null;
  byUserId?: string | null;
  deviceEventId?: string | null;
  requestKey?: string | null;
  overrideReason?: string | null;
  /** An offline event: what the device did. */
  deviceDecision?: GymAccessDecision | null;
  /** The desk checks out this visit (a visitor without a customer or pass has no other handle). */
  visitId?: string | null;
  late?: boolean;
}

async function timeZone(): Promise<string> {
  return resolveTimeZone((await getSettingsLean()).general?.timezone);
}

const HOLDING_STATUSES = ["active", "paused", "expired"] as const;

/** The person's holdings: their own and the shared ones they are an active member of. */
async function holdingsOf(tx: Executor, customerId: string): Promise<HoldingFact[]> {
  const fields = { id: memberships._id, planId: memberships.planId, planName: memberships.planName, status: memberships.status, startsOn: memberships.startsOn, endsOn: memberships.endsOn };
  const own = await tx
    .select(fields)
    .from(memberships)
    .where(and(eq(memberships.customerId, customerId), inArray(memberships.status, [...HOLDING_STATUSES])))
    .orderBy(desc(memberships.endsOn))
    .limit(20);
  const shared = await tx
    .select(fields)
    .from(gymGroupMembers)
    .innerJoin(gymMemberGroups, eq(gymMemberGroups._id, gymGroupMembers.groupId))
    .innerJoin(memberships, eq(memberships._id, gymMemberGroups.membershipId))
    .where(and(eq(gymGroupMembers.customerId, customerId), eq(gymGroupMembers.status, "active"), inArray(memberships.status, [...HOLDING_STATUSES])))
    .orderBy(desc(memberships.endsOn))
    .limit(20);
  const byId = new Map<string, HoldingFact>();
  for (const row of [...own, ...shared]) byId.set(row.id, row as HoldingFact);
  return [...byId.values()];
}

/**
 * Gym & Club fixes (C13): the person's visit pack or day pass that can open the gate today: a package plan's (not a membership's
 * included items), active, started, not ended, with a visit left; the one ending first.
 */
async function passOf(executor: Executor, customerId: string, today: string): Promise<PackagePassFact | null> {
  const [row] = await executor
    .select({ id: customerPackages._id, name: customerPackages.name, startsOn: customerPackages.startsOn, endsOn: customerPackages.endsOn, totalUses: customerPackages.totalUses, usedUses: customerPackages.usedUses })
    .from(customerPackages)
    .where(
      and(
        eq(customerPackages.customerId, customerId),
        eq(customerPackages.status, "active"),
        isNull(customerPackages.membershipId),
        lte(customerPackages.startsOn, today),
        or(isNull(customerPackages.endsOn), gte(customerPackages.endsOn, today)),
        lt(customerPackages.usedUses, customerPackages.totalUses),
      ),
    )
    .orderBy(sql`${customerPackages.endsOn} asc nulls last`, customerPackages.createdAt)
    .limit(1);
  return row ? { ...row, endsOn: row.endsOn ?? null } : null;
}

/**
 * Gym & Club fixes (C13): a check-in let in by a visit pack takes one visit of it, in the gate's transaction, once per visit (a
 * second scan inside the repeat window opens no visit, so takes nothing). The use is a redemption without a sale.
 */
async function takeVisitOfPackage(tx: Tx, packageId: string, customerId: string, today: string, byUserId: string | null): Promise<void> {
  const [held] = await tx.select().from(customerPackages).where(eq(customerPackages._id, packageId)).for("update").limit(1);
  if (!held || held.customerId !== customerId || held.status !== "active" || held.usedUses >= held.totalUses) return;
  const index = held.items.findIndex((item) => item.used < item.uses);
  if (index < 0) return;
  const currency = (await getSettingsLean()).general?.defaultCurrency ?? "BDT";
  // eslint-disable-next-line react-hooks/rules-of-hooks -- a server function named use*, not a React hook
  const value = useRevenue(Number(held.value), held.totalUses, held.usedUses, 1, currency);
  const next = packageAfterChange(held, index, 1, today);
  await tx.update(customerPackages).set({ items: next.items, usedUses: next.usedUses, status: next.status, updatedAt: new Date() }).where(eq(customerPackages._id, held._id));
  await tx.insert(packageRedemptions).values({
    packageId: held._id,
    customerId,
    kind: "use",
    productId: held.items[index]!.productId,
    variantId: held.items[index]!.variantId,
    uses: 1,
    value,
    usedAfter: next.usedUses,
    leftAfter: held.totalUses - next.usedUses,
    byUserId,
  });
  await recordHoldingEvent(tx, { holdingKind: "package", holdingId: held._id, customerId, kind: "used", summary: `Check-in: 1 visit of ${held.name} · ${held.totalUses - next.usedUses} left` });
}

/** The facility at the place, locked (its capacity is counted under the lock), with the people inside now. */
async function facilityFact(tx: Tx, place: GatePlace, at: Date, settings: AccessSettingsView): Promise<FacilityFact | null> {
  if (!place.facilityId) return null;
  const [row] = await tx.select().from(gymFacilities).where(eq(gymFacilities._id, place.facilityId)).for("update").limit(1);
  if (!row || row.locationId !== place.locationId) throw new NotFoundError("Facility");
  const since = new Date(at.getTime() - settings.autoCloseHours * 3_600_000);
  const [inside] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(gymVisits)
    .where(and(eq(gymVisits.facilityId, row._id), eq(gymVisits.status, "open"), gte(gymVisits.checkedInAt, since)));
  return { id: row._id, status: row.status, days: row.days, opensAt: row.opensAt, closesAt: row.closesAt, capacity: row.capacity ?? null, inside: Number(inside?.count ?? 0) };
}

/** The decision for a customer at the place and instant (no write). */
async function verdictFor(tx: Tx, customerId: string, place: GatePlace, at: Date, settings: AccessSettingsView, zone: string): Promise<AccessVerdict> {
  const today = businessDay(at, zone);
  const [member] = await tx.select({ status: gymMembers.status }).from(gymMembers).where(eq(gymMembers.customerId, customerId)).limit(1);
  const holdings = await holdingsOf(tx, customerId);
  const rules = await rulesOfPlans(holdings.map((holding) => holding.planId), tx);
  const [customer] = await tx.select({ due: customers.balanceDue }).from(customers).where(eq(customers._id, customerId)).limit(1);
  const [visits] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(gymVisits)
    .where(and(eq(gymVisits.customerId, customerId), isNull(gymVisits.facilityId), gte(gymVisits.checkedInAt, dayStart(today, zone)), lte(gymVisits.checkedInAt, at)));
  const decided = decideAccess({
    member: member ? { status: member.status } : null,
    holdings,
    rules,
    dueBalance: Number(customer?.due ?? 0),
    settings,
    today,
    minute: businessMinuteOfDay(at, zone),
    locationId: place.locationId,
    facility: await facilityFact(tx, place, at, settings),
    visitsToday: Number(visits?.count ?? 0),
  });
  // Gym & Club fixes (C13): a visit pack or day pass opens the main entrance the membership would not; dues still count.
  const byPass = packageVerdict(decided, decided.allowed ? null : await passOf(tx, customerId, today), { today, facilityId: place.facilityId });
  if (byPass.packageId && settings.denyOnDue && Number(customer?.due ?? 0) > settings.dueAllowance) return { ...decided, reason: "overdue" };
  return byPass;
}

const placeOpen = (place: GatePlace) => and(eq(gymVisits.locationId, place.locationId), place.facilityId ? eq(gymVisits.facilityId, place.facilityId) : isNull(gymVisits.facilityId), eq(gymVisits.status, "open"));

/** Closes the person's visits left open past the auto-close hours (at check-in time + those hours). */
async function closeStaleOf(tx: Tx, who: SQL, at: Date, settings: AccessSettingsView): Promise<void> {
  const hours = settings.autoCloseHours;
  await tx
    .update(gymVisits)
    .set({ status: "auto_closed", checkedOutAt: sql`${gymVisits.checkedInAt} + make_interval(hours => ${hours})`, updatedAt: new Date() })
    .where(and(who, eq(gymVisits.status, "open"), lt(gymVisits.checkedInAt, new Date(at.getTime() - hours * 3_600_000))));
}

const later = (a: Date, b: Date) => (a.getTime() >= b.getTime() ? a : b);

interface Admitted {
  eventId: string;
  decision: GymAccessDecision;
  reason: GymAccessReason;
  verdict: AccessVerdict | null;
  visitId: string | null;
  repeat: boolean;
  mismatch: boolean;
}

/** One decision, one log row, its visit (see the module comment). */
async function admitIn(tx: Tx, input: AdmitInput): Promise<Admitted> {
  const settings = await accessSettingsOf(tx);
  const zone = await timeZone();
  const { place, at, credential } = input;
  const customerId = credential.customerId;
  const guestPassId = credential.guestPassId;
  if (customerId) await closeStaleOf(tx, eq(gymVisits.customerId, customerId), at, settings);

  // The server's own decision.
  let verdict: AccessVerdict | null = null;
  let allowed: boolean;
  let reason: GymAccessReason;
  let guestPassName: string | null = null;
  if (input.direction === "out") {
    allowed = Boolean(customerId || guestPassId || input.visitorName);
    reason = allowed ? "exit" : (credential.problem ?? "unknown_credential");
  } else if (guestPassId) {
    const [pass] = await tx.select().from(gymGuestPasses).where(eq(gymGuestPasses._id, guestPassId)).for("update").limit(1);
    if (!pass) {
      allowed = false;
      reason = "unknown_credential";
    } else {
      guestPassName = pass.guestName;
      const [used] = await tx.select({ id: gymVisits._id }).from(gymVisits).where(and(eq(gymVisits.guestPassId, guestPassId), isNull(gymVisits.facilityId))).limit(1);
      const decided = decideGuestPass({ status: pass.status, visitOn: pass.visitOn, locationId: pass.locationId, used: Boolean(used) }, { today: businessDay(at, zone), locationId: place.locationId, facilityId: place.facilityId });
      allowed = decided.allowed;
      reason = decided.reason;
    }
  } else if (customerId) {
    verdict = await verdictFor(tx, customerId, place, at, settings, zone);
    allowed = verdict.allowed;
    reason = verdict.reason;
  } else if (input.visitorName) {
    allowed = false;
    reason = "not_member";
  } else {
    allowed = false;
    reason = credential.problem ?? "unknown_credential";
  }

  // What is written: an override opens; an offline event keeps what the device did.
  let decision: GymAccessDecision = allowed ? "allowed" : "denied";
  let mismatch = false;
  let note: string | null = null;
  if (input.source === "override") {
    if (!allowed) note = `Gate said: ${REASON_MESSAGES[reason]}`;
    decision = "allowed";
    reason = "override";
  } else if (input.deviceDecision) {
    mismatch = input.deviceDecision !== decision;
    decision = input.deviceDecision;
  }

  const eventId = newId();
  let visitId: string | null = null;
  let repeat = false;
  if (decision === "allowed" && input.direction === "in") {
    const who = customerId ? eq(gymVisits.customerId, customerId) : guestPassId ? eq(gymVisits.guestPassId, guestPassId) : null;
    const [open] = who ? await tx.select({ id: gymVisits._id, checkedInAt: gymVisits.checkedInAt }).from(gymVisits).where(and(who, placeOpen(place))).for("update").limit(1) : [];
    const step = visitStep("in", open ?? null, at, settings.repeatScanSeconds);
    if (step === "repeat" && open) {
      visitId = open.id;
      repeat = true;
      if (reason === "ok" || reason === "guest") reason = "repeat";
    } else {
      if (step === "reopen" && open) {
        await tx.update(gymVisits).set({ status: "auto_closed", checkedOutAt: later(at, open.checkedInAt), updatedAt: new Date() }).where(eq(gymVisits._id, open.id));
      }
      const [made] = await tx
        .insert(gymVisits)
        .values({
          customerId,
          guestPassId,
          visitorName: guestPassName ?? (customerId ? null : (input.visitorName ?? null)),
          membershipId: verdict?.membershipId ?? null,
          locationId: place.locationId,
          facilityId: place.facilityId,
          checkedInAt: at,
          inEventId: eventId,
          status: "open",
        })
        .onConflictDoNothing()
        .returning({ id: gymVisits._id });
      if (made) {
        visitId = made.id;
        if (verdict?.packageId && customerId && input.source !== "override") await takeVisitOfPackage(tx, verdict.packageId, customerId, businessDay(at, zone), input.byUserId ?? null);
      } else if (guestPassId && !customerId) {
        // The pass went through another gate a moment ago.
        decision = "denied";
        reason = "guest_used";
      } else {
        const [again] = who ? await tx.select({ id: gymVisits._id }).from(gymVisits).where(and(who, placeOpen(place))).limit(1) : [];
        visitId = again?.id ?? null;
        repeat = true;
        if (reason === "ok") reason = "repeat";
      }
    }
  } else if (decision === "allowed" && input.direction === "out") {
    const who = input.visitId ? eq(gymVisits._id, input.visitId) : customerId ? eq(gymVisits.customerId, customerId) : guestPassId ? eq(gymVisits.guestPassId, guestPassId) : null;
    const [open] = who ? await tx.select({ id: gymVisits._id, checkedInAt: gymVisits.checkedInAt }).from(gymVisits).where(and(who, placeOpen(place))).for("update").limit(1) : [];
    if (open) {
      await tx.update(gymVisits).set({ status: "closed", checkedOutAt: later(at, open.checkedInAt), outEventId: eventId, updatedAt: new Date() }).where(eq(gymVisits._id, open.id));
      visitId = open.id;
    }
  }

  await tx.insert(gymAccessEvents).values({
    _id: eventId,
    occurredAt: at,
    locationId: place.locationId,
    facilityId: place.facilityId,
    deviceId: place.deviceId,
    source: input.source,
    direction: input.direction,
    decision,
    reason,
    credentialKind: input.source === "override" && !credential.text ? "manual" : credential.kind,
    credentialText: credentialTextFor(credential.kind, credential.text),
    customerId,
    membershipId: verdict?.membershipId ?? null,
    guestPassId,
    visitId,
    overrideReason: input.source === "override" ? (input.overrideReason ?? "") : null,
    byUserId: input.byUserId ?? null,
    deviceEventId: input.deviceEventId ?? null,
    requestKey: input.requestKey ?? null,
    late: input.late ?? false,
    mismatch,
    note: note ?? (input.visitorName && !customerId ? `Visitor: ${input.visitorName}`.slice(0, 300) : null),
  });
  return { eventId, decision, reason, verdict, visitId, repeat, mismatch };
}

async function admit(input: AdmitInput): Promise<string> {
  return withTransaction("gym.access.admit", async (tx) => (await admitIn(tx, input)).eventId);
}

/** The answer of a written event (a fresh decision, a retry, a resent device event). */
async function answerOf(eventId: string, openMs: number | null): Promise<GateAnswer> {
  const [row] = await db.select().from(gymAccessEvents).where(eq(gymAccessEvents._id, eventId)).limit(1);
  if (!row) throw new NotFoundError("Entry");
  let person: GatePerson | null = null;
  if (row.customerId) {
    const [found] = await db
      .select({ name: customers.name, memberNo: gymMembers.memberNo, photoUrl: gymMembers.photoUrl })
      .from(customers)
      .leftJoin(gymMembers, eq(gymMembers.customerId, customers._id))
      .where(eq(customers._id, row.customerId))
      .limit(1);
    person = { customerId: row.customerId, name: found?.name ?? "Customer", memberNo: found?.memberNo ?? null, photoUrl: found?.photoUrl ?? null };
  }
  let guestName: string | null = null;
  if (row.guestPassId) {
    const [pass] = await db.select({ name: gymGuestPasses.guestName }).from(gymGuestPasses).where(eq(gymGuestPasses._id, row.guestPassId)).limit(1);
    guestName = pass?.name ?? null;
  }
  let membership: GateAnswer["membership"] = null;
  if (row.membershipId) {
    const [held] = await db.select({ planName: memberships.planName, endsOn: memberships.endsOn }).from(memberships).where(eq(memberships._id, row.membershipId)).limit(1);
    membership = { id: row.membershipId, planName: held?.planName ?? null, endsOn: held?.endsOn ?? null };
  }
  // Gym & Club fixes (C13): what is left of the visit pack, now (after this check-in's visit).
  let pass: GateAnswer["package"] = null;
  if (row.customerId && !row.membershipId) {
    const held = await passOf(db, row.customerId, businessDay(row.occurredAt, await timeZone()));
    if (held) pass = { id: held.id, name: held.name, visitsLeft: held.totalUses - held.usedUses, endsOn: held.endsOn };
  }
  return {
    eventId: row._id,
    open: row.decision === "allowed",
    package: pass,
    decision: row.decision,
    reason: row.reason,
    message: REASON_MESSAGES[row.reason],
    direction: row.direction,
    person,
    guestName,
    membership,
    visitId: row.visitId ?? null,
    repeat: row.reason === "repeat",
    late: row.late,
    mismatch: row.mismatch,
    openMs: row.decision === "allowed" ? openMs : null,
    occurredAt: row.occurredAt.toISOString(),
  };
}

async function eventByRequestKey(requestKey: string | null): Promise<string | null> {
  if (!requestKey) return null;
  const [row] = await db.select({ id: gymAccessEvents._id }).from(gymAccessEvents).where(eq(gymAccessEvents.requestKey, requestKey)).limit(1);
  return row?.id ?? null;
}

async function eventByDeviceEvent(deviceId: string, deviceEventId: string | null): Promise<string | null> {
  if (!deviceEventId) return null;
  const [row] = await db.select({ id: gymAccessEvents._id }).from(gymAccessEvents).where(and(eq(gymAccessEvents.deviceId, deviceId), eq(gymAccessEvents.deviceEventId, deviceEventId))).limit(1);
  return row?.id ?? null;
}

/** A facility of the branch, or 404 (the desk's or a gate's place). */
async function checkPlace(locationId: string, facilityId: string | null): Promise<void> {
  const [branch] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch) throw new NotFoundError("Branch");
  if (facilityId) {
    const [facility] = await db.select({ locationId: gymFacilities.locationId }).from(gymFacilities).where(eq(gymFacilities._id, facilityId)).limit(1);
    if (!facility || facility.locationId !== locationId) throw new NotFoundError("Facility");
  }
}

const CREDENTIAL_KINDS: readonly GymCredentialKind[] = ["card", "qr", "member_no", "rfid", "fingerprint", "guest_pass"];
const asKind = (value: unknown): GymCredentialKind | null => (typeof value === "string" && (CREDENTIAL_KINDS as readonly string[]).includes(value) ? (value as GymCredentialKind) : null);

const manualCredential = (customerId: string): ResolvedCredential => ({ kind: "manual", text: "", customerId, guestPassId: null, problem: null });

// ------------------------------------------------------------------ the desk

export interface DeskCheckInput {
  credential?: string | null;
  kind?: string | null;
  customerId?: string | null;
  locationId: string;
  facilityId?: string | null;
  requestKey?: string | null;
}

interface DeskTarget {
  credential: ResolvedCredential;
  locationId: string;
  facilityId: string | null;
  requestKey: string | null;
}

async function deskTarget(input: DeskCheckInput, viewer: GymViewer): Promise<DeskTarget> {
  const { problems, add } = problemsBag();
  const locationId = optionalId(input.locationId, "locationId", add);
  if (!locationId) add("locationId", "The branch");
  const facilityId = optionalId(input.facilityId, "facilityId", add);
  const customerId = optionalId(input.customerId, "customerId", add);
  const text = clean(input.credential);
  if (!customerId && !text) add("credential", "Scan a card or type a member no., or choose the customer");
  const requestKey = clean(input.requestKey).slice(0, 120) || null;
  failIf(problems);
  requireBranch(viewer, locationId!);
  await checkPlace(locationId!, facilityId);
  const credential = customerId
    ? manualCredential(customerId)
    : await resolveCredential(text, asKind(input.kind), { locationId, actor: { userId: viewer.userId, scope: viewer.scope } });
  if (customerId) {
    const [customer] = await db.select({ id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
  }
  return { credential, locationId: locationId!, facilityId, requestKey };
}

/** What the gate would say for this person here now, written nowhere (the desk's scan box, the member page's card scan). */
export async function previewAccess(input: DeskCheckInput, viewer: GymViewer): Promise<{ credential: { kind: GymCredentialKind; found: boolean; problem: string | null }; person: GatePerson | null; verdict: AccessVerdict & { message: string } }> {
  requireAny(viewer, READ_ACCESS);
  const target = await deskTarget({ ...input, requestKey: null }, viewer);
  const place: GatePlace = { locationId: target.locationId, facilityId: target.facilityId, deviceId: null };
  const customerId = target.credential.customerId;
  const guestPassId = target.credential.guestPassId;
  const none = (allowed: boolean, reason: GymAccessReason): AccessVerdict => ({ allowed, reason, membershipId: null, planName: null, endsOn: null });
  // Read in a transaction that writes nothing (the facility row is locked while its people are counted, then let go).
  const verdict = await withTransaction("gym.access.preview", async (tx) => {
    const zone = await timeZone();
    if (customerId) return verdictFor(tx, customerId, place, new Date(), await accessSettingsOf(tx), zone);
    if (!guestPassId) return none(false, target.credential.problem ?? "unknown_credential");
    const [pass] = await tx.select().from(gymGuestPasses).where(eq(gymGuestPasses._id, guestPassId)).limit(1);
    if (!pass) return none(false, "unknown_credential");
    const [used] = await tx.select({ id: gymVisits._id }).from(gymVisits).where(and(eq(gymVisits.guestPassId, guestPassId), isNull(gymVisits.facilityId))).limit(1);
    const decided = decideGuestPass({ status: pass.status, visitOn: pass.visitOn, locationId: pass.locationId, used: Boolean(used) }, { today: businessDay(new Date(), zone), locationId: place.locationId, facilityId: place.facilityId });
    return none(decided.allowed, decided.reason);
  });
  let person: GatePerson | null = null;
  if (customerId) {
    const [row] = await db.select({ name: customers.name, memberNo: gymMembers.memberNo, photoUrl: gymMembers.photoUrl }).from(customers).leftJoin(gymMembers, eq(gymMembers.customerId, customers._id)).where(eq(customers._id, customerId)).limit(1);
    person = { customerId, name: row?.name ?? "Customer", memberNo: row?.memberNo ?? null, photoUrl: row?.photoUrl ?? null };
  }
  return {
    credential: { kind: target.credential.kind, found: Boolean(customerId || target.credential.guestPassId), problem: target.credential.problem },
    person,
    verdict: { ...verdict, message: REASON_MESSAGES[verdict.reason] },
  };
}

/** The desk checks someone in (`in`) or out (`out`): the same decision as a gate, written as `desk`. */
export async function deskCheck(direction: GymAccessDirection, input: DeskCheckInput, viewer: GymViewer): Promise<GateAnswer> {
  requireAny(viewer, WRITE_GATE);
  const target = await deskTarget(input, viewer);
  const again = await eventByRequestKey(target.requestKey);
  if (again) return answerOf(again, null);
  try {
    const eventId = await admit({
      place: { locationId: target.locationId, facilityId: target.facilityId, deviceId: null },
      at: new Date(),
      direction,
      source: "desk",
      credential: target.credential,
      byUserId: actorId(viewer),
      requestKey: target.requestKey,
    });
    return answerOf(eventId, null);
  } catch (error) {
    if (uniqueViolationConstraint(error) === "gym_access_events_request_key") {
      const id = await eventByRequestKey(target.requestKey);
      if (id) return answerOf(id, null);
    }
    throw error;
  }
}

export interface OverrideInput extends DeskCheckInput {
  visitorName?: string | null;
  reason: string;
}

/** A manual override (`gym.override`): opens for a person the gate refused, or a named visitor; the reason is kept. */
export async function overrideEntry(input: OverrideInput, viewer: GymViewer): Promise<GateAnswer> {
  requireAny(viewer, WRITE_OVERRIDE);
  const { problems, add } = problemsBag();
  const reason = clean(input.reason).slice(0, 300);
  if (reason.length < 3) add("reason", "Why the gate is opened");
  const visitorName = clean(input.visitorName).slice(0, 200) || null;
  if (!input.customerId && !clean(input.credential) && !visitorName) add("customerId", "The customer, a scanned card or the visitor's name");
  failIf(problems);
  let target: DeskTarget;
  if (!input.customerId && !clean(input.credential)) {
    const locationId = idOrNotFound(input.locationId, "Branch");
    const facilityId = input.facilityId ? idOrNotFound(input.facilityId, "Facility") : null;
    requireBranch(viewer, locationId);
    await checkPlace(locationId, facilityId);
    target = { credential: { kind: "manual", text: "", customerId: null, guestPassId: null, problem: null }, locationId, facilityId, requestKey: clean(input.requestKey).slice(0, 120) || null };
  } else {
    target = await deskTarget(input, viewer);
  }
  const again = await eventByRequestKey(target.requestKey);
  if (again) return answerOf(again, null);
  const eventId = await admit({
    place: { locationId: target.locationId, facilityId: target.facilityId, deviceId: null },
    at: new Date(),
    direction: "in",
    source: "override",
    credential: target.credential,
    visitorName,
    byUserId: actorId(viewer),
    requestKey: target.requestKey,
    overrideReason: reason,
  });
  return answerOf(eventId, null);
}

/** The desk checks an open visit out by its id (a member who left without scanning). */
export async function checkOutVisit(visitId: string, viewer: GymViewer): Promise<GateAnswer> {
  requireAny(viewer, WRITE_GATE);
  const id = idOrNotFound(visitId, "Visit");
  const [visit] = await db.select().from(gymVisits).where(eq(gymVisits._id, id)).limit(1);
  if (!visit || !canAccessLocation(viewer.scope, visit.locationId)) throw new NotFoundError("Visit");
  const credential: ResolvedCredential = { kind: "manual", text: "", customerId: visit.customerId ?? null, guestPassId: visit.guestPassId ?? null, problem: null };
  const eventId = await admit({
    place: { locationId: visit.locationId, facilityId: visit.facilityId ?? null, deviceId: null },
    at: new Date(),
    direction: "out",
    source: "desk",
    credential,
    visitorName: visit.visitorName ?? null,
    byUserId: actorId(viewer),
    visitId: visit._id,
  });
  return answerOf(eventId, null);
}

// ------------------------------------------------------------------ a paired gate device

export interface GateScanInput {
  credential: string;
  kind?: string | null;
  direction?: GymAccessDirection | null;
  /** The device's own id of this read: a resend answers the first. */
  deviceEventId?: string | null;
}

const directionAt = (device: GateDeviceContext, asked: GymAccessDirection | null | undefined): GymAccessDirection => (device.direction === "both" ? (asked === "out" ? "out" : "in") : device.direction);

/** A gate's online read: the decision now, written as `gate`, the answer the hardware opens on. */
export async function gateScan(device: GateDeviceContext, input: GateScanInput): Promise<GateAnswer> {
  const deviceEventId = clean(input.deviceEventId).slice(0, 80) || null;
  const again = await eventByDeviceEvent(device.deviceId, deviceEventId);
  if (again) return answerOf(again, device.openMs);
  const place: GatePlace = { locationId: device.locationId, facilityId: device.facilityId, deviceId: device.deviceId };
  const credential = await resolveCredential(input.credential, asKind(input.kind), { locationId: device.locationId });
  try {
    const eventId = await admit({ place, at: new Date(), direction: directionAt(device, input.direction), source: "gate", credential, deviceEventId });
    return answerOf(eventId, device.openMs);
  } catch (error) {
    if (uniqueViolationConstraint(error) === "gym_access_events_device_event_key") {
      const id = await eventByDeviceEvent(device.deviceId, deviceEventId);
      if (id) return answerOf(id, device.openMs);
    }
    throw error;
  }
}

export interface OfflineResult {
  deviceEventId: string;
  status: "recorded" | "duplicate" | "rejected";
  eventId: string | null;
  decision: GymAccessDecision | null;
  reason: GymAccessReason | null;
  late: boolean;
  mismatch: boolean;
  problem: string | null;
}

export const MAX_OFFLINE_BATCH = 500;

/** A gate's offline events, sent later in one batch (see the module comment). Sending the same batch twice writes it once. */
export async function gateOfflineBatch(device: GateDeviceContext, events: readonly OfflineEventInput[]): Promise<{ recorded: number; duplicates: number; rejected: number; results: OfflineResult[] }> {
  if (events.length > MAX_OFFLINE_BATCH) failIf({ events: [`At most ${MAX_OFFLINE_BATCH} events at once`] });
  const ids = [...new Set(events.map((event) => clean(event.deviceEventId).slice(0, 80)).filter(Boolean))];
  if (ids.length !== events.length && events.some((event) => !clean(event.deviceEventId))) failIf({ events: ["Every event needs the device's event id"] });
  const known = new Set<string>();
  for (let index = 0; index < ids.length; index += 200) {
    const slice = ids.slice(index, index + 200);
    const rows = await db.select({ id: gymAccessEvents.deviceEventId }).from(gymAccessEvents).where(and(eq(gymAccessEvents.deviceId, device.deviceId), inArray(gymAccessEvents.deviceEventId, slice)));
    for (const row of rows) if (row.id) known.add(row.id);
  }
  const settings = await accessSettingsOf();
  const normalized = events.map((event) => ({ ...event, deviceEventId: clean(event.deviceEventId).slice(0, 80) }));
  const plan = planOfflineBatch(normalized, known, new Date(), settings.lateAfterMinutes);
  const results: OfflineResult[] = [];
  const place: GatePlace = { locationId: device.locationId, facilityId: device.facilityId, deviceId: device.deviceId };
  for (const event of plan.fresh) {
    const credential = await resolveCredential(event.credential, asKind(event.kind), { locationId: device.locationId });
    try {
      const admitted = await withTransaction("gym.access.offline", async (tx) =>
        admitIn(tx, {
          place,
          at: event.at,
          direction: directionAt(device, event.direction),
          source: "offline",
          credential,
          deviceEventId: event.deviceEventId,
          deviceDecision: event.decision === "denied" ? "denied" : "allowed",
          late: event.late,
        }),
      );
      results.push({ deviceEventId: event.deviceEventId, status: "recorded", eventId: admitted.eventId, decision: admitted.decision, reason: admitted.reason, late: event.late, mismatch: admitted.mismatch, problem: null });
    } catch (error) {
      if (uniqueViolationConstraint(error) !== "gym_access_events_device_event_key") throw error;
      plan.duplicates.push(event.deviceEventId);
    }
  }
  for (const id of plan.duplicates) results.push({ deviceEventId: id, status: "duplicate", eventId: null, decision: null, reason: null, late: false, mismatch: false, problem: null });
  for (const item of plan.rejected) results.push({ deviceEventId: item.deviceEventId, status: "rejected", eventId: null, decision: null, reason: null, late: false, mismatch: false, problem: item.problem });
  return { recorded: results.filter((result) => result.status === "recorded").length, duplicates: plan.duplicates.length, rejected: plan.rejected.length, results };
}

// ------------------------------------------------------------------ reading the log and who is in

export interface EntryView {
  id: string;
  occurredAt: string;
  receivedAt: string;
  locationId: string;
  locationName: string | null;
  facilityId: string | null;
  facilityName: string | null;
  deviceId: string | null;
  source: GymAccessSource;
  direction: GymAccessDirection;
  decision: GymAccessDecision;
  reason: GymAccessReason;
  message: string;
  credentialKind: GymCredentialKind;
  credentialText: string | null;
  customer: { id: string; name: string } | null;
  guestPassId: string | null;
  membershipId: string | null;
  visitId: string | null;
  overrideReason: string | null;
  byUserId: string | null;
  late: boolean;
  mismatch: boolean;
  note: string | null;
}

export interface EntryQuery {
  locationId?: string;
  facilityId?: string;
  customerId?: string;
  from?: string;
  to?: string;
  decision?: GymAccessDecision;
  source?: GymAccessSource;
  flagged?: boolean;
  limit?: number;
  cursor?: string;
}

export function encodeEntryCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`, "utf8").toString("base64url");
}

export function decodeEntryCursor(cursor: string | undefined | null): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [iso, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const at = new Date(iso ?? "");
  return !Number.isNaN(at.getTime()) && id && isValidId(id) ? { at, id: id.toLowerCase() } : null;
}

const scopeWhere = (viewer: GymViewer, column: typeof gymAccessEvents.locationId | typeof gymVisits.locationId): SQL | null =>
  viewer.scope.locationIds === null ? null : viewer.scope.locationIds.length ? inArray(column, [...viewer.scope.locationIds]) : sql`false`;

/** The entry log, newest first, a page at a time (`{ items, nextCursor }`), inside the asker's branches. */
export async function listEntries(query: EntryQuery, viewer: GymViewer): Promise<{ items: EntryView[]; nextCursor: string | null }> {
  requireAny(viewer, READ_ACCESS);
  const zone = await timeZone();
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 50) || 50, 1), 200);
  const where: SQL[] = [];
  const scope = scopeWhere(viewer, gymAccessEvents.locationId);
  if (scope) where.push(scope);
  if (query.locationId) where.push(eq(gymAccessEvents.locationId, idOrNotFound(query.locationId, "Branch")));
  if (query.facilityId) where.push(eq(gymAccessEvents.facilityId, idOrNotFound(query.facilityId, "Facility")));
  if (query.customerId) where.push(eq(gymAccessEvents.customerId, idOrNotFound(query.customerId, "Customer")));
  if (query.from && isDay(query.from)) where.push(gte(gymAccessEvents.occurredAt, dayStart(query.from, zone)));
  if (query.to && isDay(query.to)) where.push(lt(gymAccessEvents.occurredAt, dayStart(nextDay(query.to), zone)));
  if (query.decision) where.push(eq(gymAccessEvents.decision, query.decision));
  if (query.source) where.push(eq(gymAccessEvents.source, query.source));
  if (query.flagged) where.push(or(eq(gymAccessEvents.late, true), eq(gymAccessEvents.mismatch, true), eq(gymAccessEvents.source, "override"))!);
  const cursor = decodeEntryCursor(query.cursor);
  if (cursor) where.push(or(lt(gymAccessEvents.occurredAt, cursor.at), and(eq(gymAccessEvents.occurredAt, cursor.at), lt(gymAccessEvents._id, cursor.id)))!);
  const rows = await db
    .select({ event: gymAccessEvents, locationName: locations.name, facilityName: gymFacilities.name, customerName: customers.name })
    .from(gymAccessEvents)
    .leftJoin(locations, eq(locations._id, gymAccessEvents.locationId))
    .leftJoin(gymFacilities, eq(gymFacilities._id, gymAccessEvents.facilityId))
    .leftJoin(customers, eq(customers._id, gymAccessEvents.customerId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(gymAccessEvents.occurredAt), desc(gymAccessEvents._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    items: page.map(({ event, locationName, facilityName, customerName }) => ({
      id: event._id,
      occurredAt: event.occurredAt.toISOString(),
      receivedAt: event.receivedAt.toISOString(),
      locationId: event.locationId,
      locationName: locationName ?? null,
      facilityId: event.facilityId ?? null,
      facilityName: facilityName ?? null,
      deviceId: event.deviceId ?? null,
      source: event.source,
      direction: event.direction,
      decision: event.decision,
      reason: event.reason,
      message: REASON_MESSAGES[event.reason],
      credentialKind: event.credentialKind,
      credentialText: event.credentialText ?? null,
      customer: event.customerId ? { id: event.customerId, name: customerName ?? "Customer" } : null,
      guestPassId: event.guestPassId ?? null,
      membershipId: event.membershipId ?? null,
      visitId: event.visitId ?? null,
      overrideReason: event.overrideReason ?? null,
      byUserId: event.byUserId ?? null,
      late: event.late,
      mismatch: event.mismatch,
      note: event.note ?? null,
    })),
    nextCursor: rows.length > limit && last ? encodeEntryCursor(last.event.occurredAt, last.event._id) : null,
  };
}

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

export interface VisitView {
  id: string;
  customer: { id: string; name: string } | null;
  memberNo: string | null;
  visitorName: string | null;
  guestPassId: string | null;
  locationId: string;
  facilityId: string | null;
  facilityName: string | null;
  checkedInAt: string;
  checkedOutAt: string | null;
  status: "open" | "closed" | "auto_closed";
  minutes: number | null;
}

async function visitViews(where: SQL | undefined, limit: number): Promise<VisitView[]> {
  const rows = await db
    .select({ visit: gymVisits, customerName: customers.name, memberNo: gymMembers.memberNo, facilityName: gymFacilities.name })
    .from(gymVisits)
    .leftJoin(customers, eq(customers._id, gymVisits.customerId))
    .leftJoin(gymMembers, eq(gymMembers.customerId, gymVisits.customerId))
    .leftJoin(gymFacilities, eq(gymFacilities._id, gymVisits.facilityId))
    .where(where)
    .orderBy(desc(gymVisits.checkedInAt))
    .limit(limit);
  return rows.map(({ visit, customerName, memberNo, facilityName }) => ({
    id: visit._id,
    customer: visit.customerId ? { id: visit.customerId, name: customerName ?? "Customer" } : null,
    memberNo: memberNo ?? null,
    visitorName: visit.visitorName ?? null,
    guestPassId: visit.guestPassId ?? null,
    locationId: visit.locationId,
    facilityId: visit.facilityId ?? null,
    facilityName: facilityName ?? null,
    checkedInAt: visit.checkedInAt.toISOString(),
    checkedOutAt: visit.checkedOutAt?.toISOString() ?? null,
    status: visit.status,
    minutes: visit.checkedOutAt ? Math.round((visit.checkedOutAt.getTime() - visit.checkedInAt.getTime()) / 60_000) : null,
  }));
}

/** Who is inside now at a branch (open visits younger than the auto-close hours), newest first. A short list (≤ 500). */
export async function whoIsIn(query: { locationId?: string; facilityId?: string }, viewer: GymViewer): Promise<{ visits: VisitView[]; count: number }> {
  requireAny(viewer, READ_ACCESS);
  const settings = await accessSettingsOf();
  const where: SQL[] = [eq(gymVisits.status, "open"), gte(gymVisits.checkedInAt, new Date(Date.now() - settings.autoCloseHours * 3_600_000))];
  const scope = scopeWhere(viewer, gymVisits.locationId);
  if (scope) where.push(scope);
  if (query.locationId) where.push(eq(gymVisits.locationId, idOrNotFound(query.locationId, "Branch")));
  if (query.facilityId) where.push(eq(gymVisits.facilityId, idOrNotFound(query.facilityId, "Facility")));
  const visits = await visitViews(and(...where), 500);
  return { visits, count: visits.length };
}

/** A customer's last visits (the member page). A short list (≤ 100). */
export async function visitsOf(customerId: string, viewer: GymViewer): Promise<VisitView[]> {
  requireAny(viewer, READ_ACCESS);
  const id = idOrNotFound(customerId, "Customer");
  const scope = scopeWhere(viewer, gymVisits.locationId);
  return visitViews(scope ? and(eq(gymVisits.customerId, id), scope) : eq(gymVisits.customerId, id), 100);
}

/** Closes every visit left open past its facility's closing or the auto-close hours (D-786: the daily job `gym-access.daily`). */
export async function closeStaleVisits(at: Date = new Date()): Promise<number> {
  const settings = await accessSettingsOf();
  const rule = { autoCloseHours: settings.autoCloseHours, timeZone: await timeZone() };
  const rows = await db
    .select({ id: gymVisits._id, checkedInAt: gymVisits.checkedInAt, facilityClosesAt: gymFacilities.closesAt })
    .from(gymVisits)
    .leftJoin(gymFacilities, eq(gymFacilities._id, gymVisits.facilityId))
    .where(and(eq(gymVisits.status, "open"), lt(gymVisits.checkedInAt, at)))
    .orderBy(gymVisits.checkedInAt)
    .limit(5000);
  let closed = 0;
  for (const row of rows) {
    const closeAt = staleVisitCloseAt({ checkedInAt: row.checkedInAt, facilityClosesAt: row.facilityClosesAt ?? null }, rule, at);
    if (!closeAt) continue;
    // Only a row still open is touched: a second run, or a check-out in between, closes nothing more.
    const done = await db
      .update(gymVisits)
      .set({ status: "auto_closed", checkedOutAt: closeAt, updatedAt: new Date() })
      .where(and(eq(gymVisits._id, row.id), eq(gymVisits.status, "open")))
      .returning({ id: gymVisits._id });
    closed += done.length;
  }
  return closed;
}
