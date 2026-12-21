import { and, asc, count, desc, eq, gte, ilike, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  customerPackages,
  customers,
  locations,
  membershipEvents,
  memberships,
  packageRedemptions,
  type HeldPackageItemJson,
  type HoldingEventKind,
  type HoldingKind,
  type MemberBenefitsJson,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { audit } from "../audit";
import { likeContains } from "../api/validate";
import { addDays, businessDay, resolveTimeZone } from "../dates/business-time";
import { daysBetween } from "../accounting/deferred-revenue-schedule";
import { recogniseUsageRemainder } from "@/lib/port-shims/deferred-revenue";
import { isValidId } from "../ids";
import { queueModuleNoticeInTx, reminderRef } from "@/lib/port-shims/lane-notices";
import { noticeIsOn } from "@/lib/port-shims/lane-notices";
import { getSettingsLean } from "../settings/settings-store";
import {
  ENDING_TAB_DAYS,
  bestBenefit,
  coveringItemIndex,
  extendedEnd,
  holdingState,
  itemsAfter,
  packageStatusAfter,
  type HoldingState,
} from "./membership-rules";
import type { PlanActor } from "./plan-store";
import { groupMemberBenefits } from "../gym/members/member-groups";

/**
 * CG3 W3-T6 (G8.4, G13.1; D-526): the holdings, what customers own (SV24 Holders and Ending soon, SV26, the customer's
 * card, the till's sheet). Read with `memberships.view` (the till's sheet with `memberships.sell`); changed with
 * `memberships.manage`. A holding is changed, never deleted: extended, paused (memberships), cancelled; every change writes a
 * `membership_events` row and an audit entry.
 */

export interface HoldingItemView {
  productId: string;
  variantId: string | null;
  name: string;
  uses: number;
  used: number;
  left: number;
}

export interface HoldingView {
  id: string;
  kind: HoldingKind;
  planId: string | null;
  planName: string;
  customerId: string;
  customerName: string;
  status: string;
  state: HoldingState;
  startsOn: string;
  endsOn: string | null;
  /** A package: uses left and bought; a membership: 0 and 0. */
  left: number;
  total: number;
  used: number;
  value: number;
  /** A package: what the uses left are worth (price x left / total); a membership: 0. */
  valueLeft: number;
  saleId: string;
  saleNumber: string;
  locationId: string;
  locationName: string | null;
  boughtAt: string;
  items: HoldingItemView[];
  benefits: MemberBenefitsJson | null;
  savedTotal: number;
  pointsEarned: number;
  /** A membership: sales made at member prices this period (not kept by this module: 0 until pricing records them). */
  visitsThisPeriod: number;
}

export interface HoldingUseView {
  id: string;
  at: string;
  kind: "use" | "give_back";
  itemName: string;
  uses: number;
  saleId: string | null;
  saleNumber: string | null;
  appointmentId: string | null;
  byName: string | null;
  leftAfter: number;
}

export interface HoldingEventView {
  id: string;
  at: string;
  kind: HoldingEventKind;
  summary: string;
  reason: string | null;
  byName: string | null;
}

export interface HoldingDetail extends HoldingView {
  uses: HoldingUseView[];
  history: HoldingEventView[];
}

async function clockOf(): Promise<{ today: string }> {
  const settings = await getSettingsLean();
  return { today: businessDay(new Date(), resolveTimeZone(settings.general?.timezone)) };
}

type PackageRow = typeof customerPackages.$inferSelect;
type MembershipRow = typeof memberships.$inferSelect;

const itemViewsOf = (items: readonly HeldPackageItemJson[]): HoldingItemView[] => items.map((item) => ({ ...item, left: item.uses - item.used }));

async function namesOf(customerIds: readonly string[], locationIds: readonly string[], executor: Executor): Promise<{ customer: Map<string, string>; location: Map<string, string> }> {
  const customerRows = customerIds.length ? await executor.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, [...new Set(customerIds)])) : [];
  const locationRows = locationIds.length ? await executor.select({ id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, [...new Set(locationIds)])) : [];
  return { customer: new Map(customerRows.map((row) => [row.id, row.name])), location: new Map(locationRows.map((row) => [row.id, row.name])) };
}

function packageView(row: PackageRow, today: string, names: { customer: Map<string, string>; location: Map<string, string> }): HoldingView {
  const used = row.usedUses;
  return {
    id: row._id,
    kind: "package",
    planId: row.packagePlanId ?? null,
    planName: row.name,
    customerId: row.customerId,
    customerName: names.customer.get(row.customerId) ?? "Customer",
    status: row.status,
    state: holdingState(row.status, row.endsOn ?? null, today),
    startsOn: row.startsOn,
    endsOn: row.endsOn ?? null,
    left: row.totalUses - used,
    total: row.totalUses,
    used,
    value: row.value,
    valueLeft: row.totalUses > 0 ? Math.round(((row.value * (row.totalUses - used)) / row.totalUses) * 10_000) / 10_000 : 0,
    saleId: row.saleId,
    saleNumber: row.saleNumber,
    locationId: row.locationId,
    locationName: names.location.get(row.locationId) ?? null,
    boughtAt: row.createdAt.toISOString(),
    items: itemViewsOf(row.items),
    benefits: null,
    savedTotal: 0,
    pointsEarned: 0,
    visitsThisPeriod: 0,
  };
}

function membershipView(row: MembershipRow, today: string, names: { customer: Map<string, string>; location: Map<string, string> }): HoldingView {
  return {
    id: row._id,
    kind: "membership",
    planId: row.planId,
    planName: row.planName,
    customerId: row.customerId,
    customerName: names.customer.get(row.customerId) ?? "Customer",
    status: row.status,
    state: holdingState(row.status, row.endsOn, today),
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    left: 0,
    total: 0,
    used: 0,
    value: row.value,
    valueLeft: 0,
    saleId: row.saleId,
    saleNumber: row.saleNumber,
    locationId: row.locationId,
    locationName: names.location.get(row.locationId) ?? null,
    boughtAt: row.createdAt.toISOString(),
    items: [],
    benefits: row.benefits,
    savedTotal: row.savedTotal,
    pointsEarned: row.pointsEarned,
    visitsThisPeriod: 0,
  };
}

async function viewsOf(packageRows: readonly PackageRow[], membershipRows: readonly MembershipRow[], executor: Executor): Promise<HoldingView[]> {
  const { today } = await clockOf();
  const names = await namesOf([...packageRows.map((row) => row.customerId), ...membershipRows.map((row) => row.customerId)], [...packageRows.map((row) => row.locationId), ...membershipRows.map((row) => row.locationId)], executor);
  return [...packageRows.map((row) => packageView(row, today, names)), ...membershipRows.map((row) => membershipView(row, today, names))];
}

export interface HoldingQuery {
  tab?: "holders" | "ending_soon";
  kind?: HoldingKind;
  status?: string;
  planId?: string;
  customerId?: string;
  search?: string;
  page: number;
  limit: number;
}

/** The holdings of both kinds, the soonest ending first on the Ending soon tab, the latest bought first otherwise. */
export async function listHoldings(query: HoldingQuery): Promise<{ items: HoldingView[]; total: number; endingSoon: number }> {
  const db = getDb();
  const { today } = await clockOf();
  const horizon = addDays(today, ENDING_TAB_DAYS);
  const ending = query.tab === "ending_soon";
  const needle = (query.search ?? "").trim();
  const customerMatch = needle ? db.select({ id: customers._id }).from(customers).where(ilike(customers.name, likeContains(needle))) : null;
  const packageWhere = and(
    query.status ? eq(customerPackages.status, query.status as PackageRow["status"]) : undefined,
    query.planId ? eq(customerPackages.packagePlanId, query.planId) : undefined,
    query.customerId ? eq(customerPackages.customerId, query.customerId) : undefined,
    ending ? and(eq(customerPackages.status, "active"), isNotNull(customerPackages.endsOn), gte(customerPackages.endsOn, today), lte(customerPackages.endsOn, horizon)) : undefined,
    customerMatch ? or(inArray(customerPackages.customerId, customerMatch), ilike(customerPackages.name, likeContains(needle))) : undefined,
  );
  const membershipWhere = and(
    query.status ? eq(memberships.status, query.status as MembershipRow["status"]) : undefined,
    query.planId ? eq(memberships.planId, query.planId) : undefined,
    query.customerId ? eq(memberships.customerId, query.customerId) : undefined,
    ending ? and(eq(memberships.status, "active"), gte(memberships.endsOn, today), lte(memberships.endsOn, horizon)) : undefined,
    customerMatch ? or(inArray(memberships.customerId, customerMatch), ilike(memberships.planName, likeContains(needle))) : undefined,
  );
  const packageRows = query.kind === "membership" ? [] : await db.select().from(customerPackages).where(packageWhere).orderBy(desc(customerPackages.createdAt)).limit(1000);
  const membershipRows = query.kind === "package" ? [] : await db.select().from(memberships).where(membershipWhere).orderBy(desc(memberships.createdAt)).limit(1000);
  const all = await viewsOf(packageRows, membershipRows, db);
  all.sort((a, b) => (ending ? (a.endsOn ?? "9999").localeCompare(b.endsOn ?? "9999") : b.boughtAt.localeCompare(a.boughtAt)));
  const start = (query.page - 1) * query.limit;
  const [pack] = await db.select({ n: count() }).from(customerPackages).where(and(eq(customerPackages.status, "active"), isNotNull(customerPackages.endsOn), gte(customerPackages.endsOn, today), lte(customerPackages.endsOn, horizon)));
  const [member] = await db.select({ n: count() }).from(memberships).where(and(eq(memberships.status, "active"), gte(memberships.endsOn, today), lte(memberships.endsOn, horizon)));
  return { items: all.slice(start, start + query.limit), total: all.length, endingSoon: Number(pack?.n ?? 0) + Number(member?.n ?? 0) };
}

async function holdingRow(id: string, executor: Executor, lock = false): Promise<{ kind: "package"; row: PackageRow } | { kind: "membership"; row: MembershipRow } | null> {
  if (!isValidId(id)) return null;
  const holdingId = id.toLowerCase();
  const packageQuery = executor.select().from(customerPackages).where(eq(customerPackages._id, holdingId)).limit(1);
  const [pack] = lock ? await packageQuery.for("update") : await packageQuery;
  if (pack) return { kind: "package", row: pack };
  const memberQuery = executor.select().from(memberships).where(eq(memberships._id, holdingId)).limit(1);
  const [member] = lock ? await memberQuery.for("update") : await memberQuery;
  return member ? { kind: "membership", row: member } : null;
}

export async function readHolding(id: string): Promise<HoldingDetail> {
  const db = getDb();
  const found = await holdingRow(id, db);
  if (!found) throw new NotFoundError("Membership or package");
  const [view] = found.kind === "package" ? await viewsOf([found.row], [], db) : await viewsOf([], [found.row], db);
  const holdingId = found.row._id;
  const useRows =
    found.kind === "package"
      ? await db.select().from(packageRedemptions).where(eq(packageRedemptions.packageId, holdingId)).orderBy(desc(packageRedemptions.createdAt), desc(packageRedemptions._id))
      : [];
  const itemName = new Map(found.kind === "package" ? found.row.items.map((item) => [`${item.productId}:${item.variantId ?? ""}`, item.name]) : []);
  const eventRows = await db.select().from(membershipEvents).where(and(eq(membershipEvents.holdingKind, found.kind), eq(membershipEvents.holdingId, holdingId))).orderBy(desc(membershipEvents.createdAt), desc(membershipEvents._id));
  return {
    ...view!,
    uses: useRows.map((row) => ({
      id: row._id,
      at: row.createdAt.toISOString(),
      kind: row.kind,
      itemName: itemName.get(`${row.productId}:${row.variantId ?? ""}`) ?? itemName.get(`${row.productId}:`) ?? "Item",
      uses: row.uses,
      saleId: row.saleId ?? null,
      saleNumber: row.saleNumber ?? null,
      appointmentId: row.appointmentId ?? null,
      byName: row.byName ?? null,
      leftAfter: row.leftAfter,
    })),
    history: eventRows.map((row) => ({ id: row._id, at: row.createdAt.toISOString(), kind: row.kind, summary: row.summary, reason: row.reason ?? null, byName: row.byName ?? null })),
  };
}

/** Writes a history row (inside the caller's transaction). */
export async function recordHoldingEvent(
  tx: Executor,
  event: { holdingKind: HoldingKind; holdingId: string; customerId: string; kind: HoldingEventKind; summary: string; reason?: string | null; actor?: { id?: string | null; name?: string | null } | null },
): Promise<void> {
  await tx.insert(membershipEvents).values({
    holdingKind: event.holdingKind,
    holdingId: event.holdingId,
    customerId: event.customerId,
    kind: event.kind,
    summary: event.summary.slice(0, 500),
    reason: event.reason?.trim().slice(0, 500) || null,
    byUserId: event.actor?.id ?? null,
    byName: event.actor?.name ?? null,
  });
}

const actorOf = (actor: PlanActor) => ({ id: actor.userId, name: actor.audit.userEmail ?? null });

function needReason(reason: string | undefined): string {
  const text = (reason ?? "").trim();
  if (!text) throw new ValidationError({ reason: ["Say why"] });
  return text.slice(0, 500);
}

/** Moves the end date: to `endsOn`, or `days` more than it is. A used-up or cancelled holding cannot be extended. */
export async function extendHolding(id: string, input: { endsOn?: string | null; days?: number | null; reason: string }, actor: PlanActor): Promise<HoldingDetail> {
  const reason = needReason(input.reason);
  await withTransaction("memberships.extend", async (tx) => {
    const found = await holdingRow(id, tx, true);
    if (!found) throw new NotFoundError("Membership or package");
    const { today } = await clockOf();
    const row = found.row;
    if (row.status === "cancelled" || (found.kind === "package" && row.status === "used_up")) throw new ConflictError("This one cannot be extended", { membershipRefusal: "not_extendable" });
    if (!row.endsOn) throw new ConflictError("This package never expires", { membershipRefusal: "never_expires" });
    const next = input.endsOn ?? (input.days ? extendedEnd(row.endsOn, input.days) : null);
    if (!next || !/^\d{4}-\d{2}-\d{2}$/.test(next)) throw new ValidationError({ endsOn: ["Choose a new end date"] });
    if (next <= row.endsOn) throw new ValidationError({ endsOn: ["The new end comes after the old one"] });
    const live = next >= today;
    if (found.kind === "package") {
      await tx.update(customerPackages).set({ endsOn: next, status: found.row.status === "expired" && live ? "active" : found.row.status, updatedAt: new Date() }).where(eq(customerPackages._id, row._id));
    } else {
      await tx.update(memberships).set({ endsOn: next, status: found.row.status === "expired" && live ? "active" : found.row.status, updatedAt: new Date() }).where(eq(memberships._id, row._id));
    }
    await recordHoldingEvent(tx, { holdingKind: found.kind, holdingId: row._id, customerId: row.customerId, kind: "extended", summary: `Extended from ${row.endsOn} to ${next}`, reason, actor: actorOf(actor) });
    await audit(actor.audit, { action: "UPDATE", resource: "membershipHolding", resourceId: row._id, resourceName: found.kind === "package" ? found.row.name : found.row.planName, changes: { summary: `Extended to ${next}: ${reason}`, before: { endsOn: row.endsOn }, after: { endsOn: next } } }, { tx });
  });
  return readHolding(id);
}

/**
 * Gym & Club fixes (C14): a pause's facts, checked: the last paused day (optional, today or later) and why (optional).
 * Pure, for the route and the tests.
 */
export function checkedPause(input: { until?: string | null; reason?: string | null } | undefined, today: string): { until: string | null; reason: string | null } {
  const until = input?.until?.trim() || null;
  if (until !== null && !/^\d{4}-\d{2}-\d{2}$/.test(until)) throw new ValidationError({ until: ["A day as YYYY-MM-DD"] });
  if (until !== null && until < today) throw new ValidationError({ until: ["The pause ends today or later"] });
  const reason = input?.reason?.trim().slice(0, 500) || null;
  return { until, reason };
}

/** A paused membership made active again: its end moves by the days it was paused (today not counted as paused). */
async function resumeRow(tx: Tx, row: MembershipRow, today: string, actor: { id: string | null; name: string | null } | null, summary = "Resumed"): Promise<boolean> {
  if (row.status !== "paused" || !row.pausedAt) return false;
  const pausedDay = businessDay(row.pausedAt, resolveTimeZone((await getSettingsLean()).general?.timezone));
  const days = Math.max(0, daysBetween(pausedDay, today) - 1);
  const moved = await tx
    .update(memberships)
    .set({ status: "active", pausedAt: null, pauseUntil: null, endsOn: extendedEnd(row.endsOn, days), updatedAt: new Date() })
    .where(and(eq(memberships._id, row._id), eq(memberships.status, "paused")))
    .returning({ id: memberships._id });
  if (moved.length === 0) return false;
  await recordHoldingEvent(tx, { holdingKind: "membership", holdingId: row._id, customerId: row.customerId, kind: "resumed", summary: `${summary}; ends ${extendedEnd(row.endsOn, days)}`, ...(actor ? { actor } : {}) });
  return true;
}

/**
 * A membership's pause; resuming moves its end by the days it was paused. Packages cannot be paused. Gym & Club fixes (C14): a
 * pause may name its last day (it resumes by itself the day after, `resumeDuePauses`) and why.
 */
export async function pauseHolding(id: string, resume: boolean, actor: PlanActor, input?: { until?: string | null; reason?: string | null }): Promise<HoldingDetail> {
  await withTransaction("memberships.pause", async (tx) => {
    const found = await holdingRow(id, tx, true);
    if (!found) throw new NotFoundError("Membership or package");
    if (found.kind !== "membership") throw new ConflictError("Only a membership can be paused", { membershipRefusal: "not_pausable" });
    const row = found.row;
    const { today } = await clockOf();
    if (!resume) {
      if (row.status !== "active") throw new ConflictError("Only an active membership can be paused", { membershipRefusal: "not_active" });
      const pause = checkedPause(input, today);
      await tx.update(memberships).set({ status: "paused", pausedAt: new Date(), pauseUntil: pause.until, updatedAt: new Date() }).where(eq(memberships._id, row._id));
      await recordHoldingEvent(tx, { holdingKind: "membership", holdingId: row._id, customerId: row.customerId, kind: "paused", summary: pause.until ? `Paused until ${pause.until}` : "Paused", reason: pause.reason, actor: actorOf(actor) });
    } else {
      if (row.status !== "paused" || !row.pausedAt) throw new ConflictError("This membership is not paused", { membershipRefusal: "not_paused" });
      await resumeRow(tx, row, today, actorOf(actor));
    }
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "membershipHolding", resourceId: row._id, resourceName: row.planName, changes: { summary: resume ? "Membership resumed" : "Membership paused" } }, { tx });
  });
  return readHolding(id);
}

/** Gym & Club fixes (C14): the daily job resumes each pause whose last day has passed. Safe to run again (it keeps to `paused`). */
export async function resumeDuePauses(today: string): Promise<number> {
  const due = await getDb()
    .select()
    .from(memberships)
    .where(and(eq(memberships.status, "paused"), isNotNull(memberships.pauseUntil), sql`${memberships.pauseUntil} < ${today}::date`))
    .limit(500);
  let resumed = 0;
  for (const row of due) {
    if (await withTransaction("memberships.resume-due", (tx) => resumeRow(tx, row, today, null, `Resumed by itself after ${row.pauseUntil}`))) resumed += 1;
  }
  return resumed;
}

/**
 * Cancels a holding. `refunded` is the till return of its line (SV26 "Cancel and refund"): the money went back through the
 * return, so nothing more is recognised. Without it the customer forfeits what is left, and a package's remainder is
 * recognised as revenue now.
 */
export async function cancelHolding(id: string, input: { reason: string; refunded?: boolean }, actor: PlanActor): Promise<HoldingDetail> {
  const reason = needReason(input.reason);
  let packageToClose: string | null = null;
  await withTransaction("memberships.cancel", async (tx) => {
    const found = await holdingRow(id, tx, true);
    if (!found) throw new NotFoundError("Membership or package");
    const row = found.row;
    if (row.status === "cancelled") throw new ConflictError("Already cancelled", { membershipRefusal: "cancelled" });
    if (found.kind === "package") {
      await tx.update(customerPackages).set({ status: "cancelled", updatedAt: new Date() }).where(eq(customerPackages._id, row._id));
      if (!input.refunded && (found.row.scheduleId ?? null)) packageToClose = row._id;
    } else {
      await tx.update(memberships).set({ status: "cancelled", pausedAt: null, pauseUntil: null, updatedAt: new Date() }).where(eq(memberships._id, row._id));
    }
    await recordHoldingEvent(tx, { holdingKind: found.kind, holdingId: row._id, customerId: row.customerId, kind: "cancelled", summary: input.refunded ? "Cancelled and refunded" : "Cancelled", reason, actor: actorOf(actor) });
    await audit(actor.audit, { action: "STATUS_CHANGE", resource: "membershipHolding", resourceId: row._id, resourceName: found.kind === "package" ? found.row.name : found.row.planName, changes: { summary: `Cancelled: ${reason}` } }, { tx });
  });
  if (packageToClose) await recogniseUsageRemainder(packageToClose);
  return readHolding(id);
}

export interface RemindResult {
  /** Holdings marked reminded: each one's reminder is queued. */
  marked: number;
  /** Reminders queued (`messaging.module-notice`). */
  queued: number;
  /** The holdings chosen that were not reminded, by why. */
  skipped: {
    /** The customer has no phone, no email and no linked Telegram. */
    noContact: number;
    /** The "Membership or package ending soon" notice is switched off (Settings, Messaging, Templates). */
    switchedOff: number;
    /** Reminded already today (the daily job or an earlier press): the customer is not told twice in a day. */
    remindedToday: number;
    /** Not found, or not active (paused, cancelled, ended). */
    notActive: number;
  };
}

/**
 * Ending soon's "Send reminder" (SV24). P3D (D-672; NT's open item, a W3-T6 gap): for each holding chosen, the
 * `membership_ending` notice is queued (`messaging.module-notice`) in the same transaction that marks it reminded, so a
 * holding is marked only when its reminder is on its way. The notice goes on every channel the customer has (the back
 * office sends no SMS or email of its own), through the notice sender: the switch, the branch's words, the consent and
 * `message_sends`, once per holding and business day (its dedupe key, module-notices.ts). Skipped and left unmarked: a
 * holding not active, a customer with no phone, email or linked Telegram, the notice switched off, and a holding reminded
 * already today (by the daily job or an earlier press).
 */
export async function remindHoldings(ids: readonly string[], actor: PlanActor, now: Date = new Date()): Promise<RemindResult> {
  const result: RemindResult = { marked: 0, queued: 0, skipped: { noContact: 0, switchedOff: 0, remindedToday: 0, notActive: 0 } };
  const zone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const today = businessDay(now, zone);
  const on = await noticeIsOn("membership_ending");
  await withTransaction("memberships.remind", async (tx) => {
    for (const id of [...new Set(ids.map((value) => value.toLowerCase()))].slice(0, 200)) {
      const found = await holdingRow(id, tx, true);
      if (!found || found.row.status !== "active") {
        result.skipped.notActive += 1;
        continue;
      }
      if (!on) {
        result.skipped.switchedOff += 1;
        continue;
      }
      if (found.row.remindedAt && businessDay(found.row.remindedAt, zone) === today) {
        result.skipped.remindedToday += 1;
        continue;
      }
      if (!(await reachable(tx, found.row.customerId))) {
        result.skipped.noContact += 1;
        continue;
      }
      const table = found.kind === "package" ? customerPackages : memberships;
      await tx.update(table).set({ remindedAt: now }).where(eq(table._id, found.row._id));
      await recordHoldingEvent(tx, { holdingKind: found.kind, holdingId: found.row._id, customerId: found.row.customerId, kind: "reminded", summary: `Reminder sent: ends ${found.row.endsOn ?? "never"}`, actor: actorOf(actor) });
      if (await queueModuleNoticeInTx(tx, { notice: "membership_ending", id: found.row._id, ref: reminderRef(found.kind, today) })) result.queued += 1;
      result.marked += 1;
    }
  });
  return result;
}

/** Whether a notice can reach the customer at all: a phone (SMS, WhatsApp), an email, or a linked Telegram chat. */
async function reachable(executor: Executor, customerId: string): Promise<boolean> {
  const [customer] = await executor.select({ phone: customers.phone, email: customers.email }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) return false;
  if (customer.phone?.trim() || (customer.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email))) return true;
  return false; // BT port wave 6: Posify has no Telegram link (posmic consentOf(customer, "telegram")).
}

// ---------------------------------------------------------------------------------------------- what a customer holds

export interface CustomerHolding extends HoldingView {
  /** The item of the package a sold item would use (for the till's and the booking's "Use package"), when asked. */
  coversItem: boolean;
}

/** A customer's live holdings (active, paused, or ending soon), the one ending first first; `cover` marks those that cover an item. */
export async function holdingsOfCustomer(customerId: string, options: { cover?: { productId: string; variantId?: string | null; uses?: number }; includeEnded?: boolean } = {}): Promise<CustomerHolding[]> {
  if (!isValidId(customerId)) throw new NotFoundError("Customer");
  const db = getDb();
  const { today } = await clockOf();
  const id = customerId.toLowerCase();
  const packageRows = await db.select().from(customerPackages).where(and(eq(customerPackages.customerId, id), options.includeEnded ? undefined : eq(customerPackages.status, "active"))).orderBy(asc(customerPackages.endsOn), asc(customerPackages.createdAt));
  const membershipRows = await db.select().from(memberships).where(and(eq(memberships.customerId, id), options.includeEnded ? undefined : inArray(memberships.status, ["active", "paused"]))).orderBy(asc(memberships.endsOn));
  const views = await viewsOf(packageRows, membershipRows, db);
  return views.map((view) => {
    const row = packageRows.find((entry) => entry._id === view.id);
    const covers = Boolean(options.cover && row && coveringItemIndex({ id: row._id, status: row.status, startsOn: row.startsOn, endsOn: row.endsOn ?? null, items: row.items }, { productId: options.cover.productId, variantId: options.cover.variantId ?? null }, options.cover.uses ?? 1, today) >= 0);
    return { ...view, coversItem: covers };
  });
}

/**
 * The member benefit a customer's active memberships give right now (the pricing seam's read); null: none. BT G Gym (D-779):
 * with the holdings of the gym groups they are an active member of (a couple's, family's or company's membership).
 */
export async function activeMemberBenefit(customerId: string, executor: Executor = getDb()): Promise<{ membershipId: string; benefits: MemberBenefitsJson } | null> {
  if (!isValidId(customerId)) return null;
  const { today } = await clockOf();
  const rows = await executor
    .select({ id: memberships._id, benefits: memberships.benefits })
    .from(memberships)
    .where(and(eq(memberships.customerId, customerId.toLowerCase()), eq(memberships.status, "active"), lte(memberships.startsOn, today), gte(memberships.endsOn, today)));
  for (const shared of await groupMemberBenefits(customerId.toLowerCase(), today, executor)) if (!rows.some((row) => row.id === shared.membershipId)) rows.push({ id: shared.membershipId, benefits: shared.benefits });
  const best = bestBenefit(rows.map((row) => row.benefits));
  const row = best ? rows.find((entry) => entry.benefits === best) : undefined;
  return row ? { membershipId: row.id, benefits: row.benefits } : null;
}

/** Adds what a sale at member prices saved and the points it earned to a membership (the pricing seam calls it). */
export async function addMemberBenefitTotals(tx: Executor, membershipId: string, totals: { saved?: number; points?: number }): Promise<void> {
  await tx
    .update(memberships)
    .set({ savedTotal: sql`${memberships.savedTotal} + ${Math.max(0, totals.saved ?? 0)}`, pointsEarned: sql`${memberships.pointsEarned} + ${Math.max(0, Math.trunc(totals.points ?? 0))}`, updatedAt: new Date() })
    .where(eq(memberships._id, membershipId));
}

/** Items after a use or a give-back, with the package status that follows (the redemption's one place that changes them). */
export function packageAfterChange(row: PackageRow, itemIndex: number, uses: number, today: string): { items: HeldPackageItemJson[]; usedUses: number; status: PackageRow["status"] } {
  const items = itemsAfter(row.items, itemIndex, uses);
  const usedUses = items.reduce((sum, item) => sum + item.used, 0);
  return { items, usedUses, status: packageStatusAfter(row.status, row.endsOn ?? null, items, today) };
}
