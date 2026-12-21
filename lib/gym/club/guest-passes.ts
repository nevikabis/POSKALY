import { and, asc, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, gymGroupMembers, gymGuestPasses, gymMemberGroups, memberships, saleLines, sales, type GymGuestStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError } from "../../api/errors";
import { actorId, clean, failIf, idOrNotFound, isDay, optionalId, problemsBag, READ_GYM, requireAny, requireBranch, shopToday, textOrNull, WRITE_CLUB, type GymViewer } from "../gym-access";
import { termsOfPlan } from "../members/plan-terms";

/**
 * BT G Gym & Club (D-779, 09 row 5): a member brings a guest. The host's membership on the visit day (their own active one,
 * or a shared one they belong to) names the plan; its terms (plan-terms.ts) give the guests free each calendar month and the
 * fee beyond. Within the quota the pass is `free`; beyond it, with a fee, it is `due` until the desk sells the guest product
 * at the till and names the sale (`paid`); without a fee the plan allows no more guests (409). Counted per host per month,
 * under the host's membership row lock so two desks cannot both give the last free pass. A pass is cancelled, never deleted.
 */

export interface GuestPassView {
  id: string;
  host: { id: string; name: string };
  membershipId: string | null;
  guestName: string;
  guestPhone: string | null;
  visitOn: string;
  locationId: string;
  fee: number;
  saleId: string | null;
  status: GymGuestStatus;
  note: string | null;
  createdAt: string;
}

export interface GuestQuota {
  membershipId: string;
  planName: string;
  quota: number;
  used: number;
  left: number;
  fee: number | null;
  guestProductId: string | null;
}

/** The calendar month of a day, first and last day. */
export function monthOf(day: string): { from: string; to: string } {
  const [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7))];
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { from: `${day.slice(0, 7)}-01`, to: `${day.slice(0, 7)}-${String(last).padStart(2, "0")}` };
}

/** The host's membership on the day: their own first, else one shared with them. */
async function hostMembership(tx: Executor, customerId: string, day: string, lock: boolean) {
  const own = tx
    .select({ id: memberships._id, planId: memberships.planId, planName: memberships.planName })
    .from(memberships)
    .where(and(eq(memberships.customerId, customerId), eq(memberships.status, "active"), lte(memberships.startsOn, day), gte(memberships.endsOn, day)))
    .orderBy(desc(memberships.endsOn))
    .limit(1);
  const [mine] = lock ? await own.for("update") : await own;
  if (mine) return mine;
  const shared = tx
    .select({ id: memberships._id, planId: memberships.planId, planName: memberships.planName })
    .from(gymGroupMembers)
    .innerJoin(gymMemberGroups, eq(gymMemberGroups._id, gymGroupMembers.groupId))
    .innerJoin(memberships, eq(memberships._id, gymMemberGroups.membershipId))
    .where(and(eq(gymGroupMembers.customerId, customerId), eq(gymGroupMembers.status, "active"), eq(memberships.status, "active"), lte(memberships.startsOn, day), gte(memberships.endsOn, day)))
    .limit(1);
  const [theirs] = lock ? await shared.for("update", { of: memberships }) : await shared;
  return theirs ?? null;
}

async function usedIn(tx: Executor, hostCustomerId: string, day: string): Promise<number> {
  const { from, to } = monthOf(day);
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(gymGuestPasses)
    .where(and(eq(gymGuestPasses.hostCustomerId, hostCustomerId), inArray(gymGuestPasses.status, ["free", "due", "paid"]), gte(gymGuestPasses.visitOn, from), lte(gymGuestPasses.visitOn, to)));
  return Number(row?.count ?? 0);
}

/** What the host may still bring this month (null: not an active member on the day). */
export async function guestQuotaOf(hostCustomerId: string, day: string | null, viewer: GymViewer): Promise<GuestQuota | null> {
  requireAny(viewer, READ_GYM);
  const host = idOrNotFound(hostCustomerId, "Customer");
  const visitOn = day && isDay(day) ? day : await shopToday();
  const membership = await hostMembership(db, host, visitOn, false);
  if (!membership) return null;
  const terms = await termsOfPlan(membership.planId);
  const used = await usedIn(db, host, visitOn);
  return { membershipId: membership.id, planName: membership.planName, quota: terms.guestQuotaPerMonth, used, left: Math.max(0, terms.guestQuotaPerMonth - used), fee: terms.guestFee, guestProductId: terms.guestProductId };
}

async function viewsOf(rows: ReadonlyArray<typeof gymGuestPasses.$inferSelect>): Promise<GuestPassView[]> {
  const ids = [...new Set(rows.map((row) => row.hostCustomerId))];
  const names = new Map((ids.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, ids)) : []).map((row) => [row.id, row.name]));
  return rows.map((row) => ({
    id: row._id,
    host: { id: row.hostCustomerId, name: names.get(row.hostCustomerId) ?? "Customer" },
    membershipId: row.membershipId ?? null,
    guestName: row.guestName,
    guestPhone: row.guestPhone ?? null,
    visitOn: row.visitOn,
    locationId: row.locationId,
    fee: Number(row.fee),
    saleId: row.saleId ?? null,
    status: row.status,
    note: row.note ?? null,
    createdAt: row.createdAt.toISOString(),
  }));
}

async function readPass(id: string, viewer: GymViewer): Promise<GuestPassView> {
  const [row] = await db.select().from(gymGuestPasses).where(eq(gymGuestPasses._id, id)).limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Guest pass");
  return (await viewsOf([row]))[0]!;
}

export interface GuestPassInput {
  hostCustomerId: string;
  guestName: string;
  guestPhone?: string | null;
  visitOn?: string | null;
  locationId: string;
  note?: string | null;
}

export async function issueGuestPass(input: GuestPassInput, viewer: GymViewer): Promise<GuestPassView> {
  requireAny(viewer, WRITE_CLUB);
  const { problems, add } = problemsBag();
  const host = optionalId(input.hostCustomerId, "hostCustomerId", add);
  if (!host) add("hostCustomerId", "The member who brings the guest");
  const locationId = optionalId(input.locationId, "locationId", add);
  if (!locationId) add("locationId", "The branch");
  const guestName = clean(input.guestName).slice(0, 200);
  if (!guestName) add("guestName", "The guest's name");
  if (input.visitOn && !isDay(input.visitOn)) add("visitOn", "A day as YYYY-MM-DD");
  failIf(problems);
  requireBranch(viewer, locationId!);
  const visitOn = input.visitOn || (await shopToday());
  const id = await withTransaction("gym.guests.issue", async (tx) => {
    const membership = await hostMembership(tx, host!, visitOn, true);
    if (!membership) throw new ConflictError("The host has no active membership on that day", { gymRefusal: "not_member" });
    const terms = await termsOfPlan(membership.planId, tx);
    const used = await usedIn(tx, host!, visitOn);
    const free = used < terms.guestQuotaPerMonth;
    if (!free && (terms.guestFee === null || terms.guestFee <= 0)) {
      throw new ConflictError(terms.guestQuotaPerMonth > 0 ? `This month's ${terms.guestQuotaPerMonth} free guests are used` : "This plan brings no guests", { gymRefusal: "guest_quota", quota: terms.guestQuotaPerMonth, used });
    }
    const [row] = await tx
      .insert(gymGuestPasses)
      .values({ hostCustomerId: host!, membershipId: membership.id, guestName, guestPhone: textOrNull(input.guestPhone, 40), visitOn, locationId: locationId!, fee: free ? 0 : terms.guestFee!, status: free ? "free" : "due", note: textOrNull(input.note, 300), byUserId: actorId(viewer) })
      .returning({ id: gymGuestPasses._id });
    return row!.id;
  });
  return readPass(id, viewer);
}

/** A due pass paid: the sale that sold the guest product at the till. */
export async function payGuestPass(id: string, input: { saleId: string }, viewer: GymViewer): Promise<GuestPassView> {
  requireAny(viewer, WRITE_CLUB);
  const passId = idOrNotFound(id, "Guest pass");
  const saleId = idOrNotFound(input.saleId, "Sale");
  await withTransaction("gym.guests.pay", async (tx) => {
    const [pass] = await tx.select().from(gymGuestPasses).where(eq(gymGuestPasses._id, passId)).for("update").limit(1);
    if (!pass || !canAccessLocation(viewer.scope, pass.locationId)) throw new NotFoundError("Guest pass");
    if (pass.status !== "due") throw new ConflictError("This pass has nothing due", { gymRefusal: "not_due" });
    const [sale] = await tx.select({ id: sales._id, status: sales.status }).from(sales).where(eq(sales._id, saleId)).limit(1);
    if (!sale || sale.status === "voided") throw new NotFoundError("Sale");
    if (pass.membershipId) {
      const [membership] = await tx.select({ planId: memberships.planId }).from(memberships).where(eq(memberships._id, pass.membershipId)).limit(1);
      const terms = membership ? await termsOfPlan(membership.planId, tx) : null;
      if (terms?.guestProductId) {
        const [line] = await tx.select({ id: saleLines._id }).from(saleLines).where(and(eq(saleLines.saleId, saleId), eq(saleLines.productId, terms.guestProductId))).limit(1);
        if (!line) throw new ConflictError("That sale did not sell the guest pass", { gymRefusal: "sale_not_matching" });
      }
    }
    await tx.update(gymGuestPasses).set({ status: "paid", saleId, updatedAt: new Date() }).where(eq(gymGuestPasses._id, passId));
  });
  return readPass(passId, viewer);
}

export async function cancelGuestPass(id: string, viewer: GymViewer): Promise<GuestPassView> {
  requireAny(viewer, WRITE_CLUB);
  const passId = idOrNotFound(id, "Guest pass");
  const [pass] = await db.select({ locationId: gymGuestPasses.locationId, status: gymGuestPasses.status }).from(gymGuestPasses).where(eq(gymGuestPasses._id, passId)).limit(1);
  if (!pass || !canAccessLocation(viewer.scope, pass.locationId)) throw new NotFoundError("Guest pass");
  if (pass.status === "paid") throw new ConflictError("A paid pass is refunded at the till: return its sale", { gymRefusal: "paid" });
  await db.update(gymGuestPasses).set({ status: "cancelled", updatedAt: new Date() }).where(eq(gymGuestPasses._id, passId));
  return readPass(passId, viewer);
}

export async function findGuestPasses(query: { day?: string; from?: string; to?: string; hostCustomerId?: string; status?: GymGuestStatus }, viewer: GymViewer): Promise<GuestPassView[]> {
  requireAny(viewer, READ_GYM);
  const where: SQL[] = [];
  if (query.day && isDay(query.day)) where.push(eq(gymGuestPasses.visitOn, query.day));
  if (query.from && isDay(query.from)) where.push(gte(gymGuestPasses.visitOn, query.from));
  if (query.to && isDay(query.to)) where.push(lte(gymGuestPasses.visitOn, query.to));
  if (query.hostCustomerId) where.push(eq(gymGuestPasses.hostCustomerId, idOrNotFound(query.hostCustomerId, "Customer")));
  if (query.status) where.push(eq(gymGuestPasses.status, query.status));
  if (viewer.scope.locationIds !== null) where.push(viewer.scope.locationIds.length ? inArray(gymGuestPasses.locationId, [...viewer.scope.locationIds]) : sql`false`);
  const rows = await db.select().from(gymGuestPasses).where(where.length ? and(...where) : undefined).orderBy(desc(gymGuestPasses.visitOn), asc(gymGuestPasses.createdAt)).limit(500);
  return viewsOf(rows);
}
