import { and, asc, desc, eq, inArray, lt, lte, max, min, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { cronRuns, hotelAuditReviews, hotelNightAudits, hotelReservations, hotelRooms, type HotelNightAuditDetail, type HotelNightAuditStatus, type HotelNightAuditTrigger } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { newId } from "../../ids";
import { postRoomNightsIn, retryOnNightLine } from "../folio/folio-charges";
import { prepareFolioNumber } from "../folio/folio-store";
import { HOTEL_KEYS, idOrNotFound, isDay, shopToday, wholeIn, type HotelViewer } from "../hotel-access";
import { auditCaughtUp, hotelOpsSettings, markAuditCaughtUp } from "../housekeeping/ops-access";
import { markDayUseNoShow } from "../reservations/day-use";
import { markNoShow } from "../reservations/reservations";
import { actorIdOf, FRONT_DESK_KEYS, FRONT_DESK_READERS, requireDesk, type HotelActor } from "./front-desk-access";
import { jobMayRetry, latestClosableNight, nightsBehindSince, nightsToAudit, runStatusOf, staleForReview } from "./night-audit-catch-up";
import { isNoShowAt, postBefore } from "./night-audit-rules";
import { shopClock } from "./stay-store";

/**
 * BT Wave 3 Lane H6 (D-790): the night audit, scheduled (`hotel.night-audit`, night-audit-jobs.ts, inside runTenant) or run
 * from the front desk.
 *
 * One run closes one night (night-audit-rules.ts) for every branch of the business:
 * - each in-house overnight stay's room nights up to that night are posted to their folios (H2's `postRoomNightsIn`, in a
 *   transaction per stay, the booking locked; a night already on a folio is never posted again, so a second run posts nothing);
 * - under the shop's rule (`hotel_ops_settings.no_show_rule`, `at_audit` by default) each booking still confirmed whose arrival
 *   is that night or earlier is marked a no-show (lane C's `markNoShow`, `isNoShowAt`: its nights freed; a day use's slot freed);
 * - a run record (`hotel_night_audits`) the desk sees: the night, the stays and nights posted, the no-shows' numbers, what
 *   failed (one stay's failure does not stop the others). The scheduled run is once per night (`hotel_night_audits_job_key`).
 *
 * HC lane D (D-813, HC-13, Q7, Q11; the pure rules in night-audit-catch-up.ts):
 * - **Catch-up**: the job and the desk audit every night since the last audited one, in order (`catchUpNightAudits`); a
 *   night the server missed is no longer lost.
 * - **Failures**: a run with failures is `done_with_failures`, each failure naming its booking and step; `retryNightAuditRun`
 *   tries only those again (the job up to three times, the desk always), the run's counts grow by what succeeded. A run left
 *   `running` for an hour (a crash) is run again whole into the same record (posting and no-shows are idempotent).
 * - **Review**: on the first catch-up a confirmed booking more than 3 days past its arrival goes to `hotel_audit_reviews`
 *   instead of becoming a no-show; every run, retry and desk batch leaves a booking with an open review alone until a member
 *   decides (night-audit-reviews.ts).
 */

export interface NightAuditFailureView {
  number: string;
  error: string;
  reservationId: string | null;
  step: "post" | "no_show" | null;
}

export interface NightAuditRunView {
  id: string;
  auditNight: string;
  trigger: HotelNightAuditTrigger;
  status: HotelNightAuditStatus;
  stays: number;
  nightsPosted: number;
  noShows: number;
  noShowNumbers: string[];
  failures: NightAuditFailureView[];
  /** HC lane D (D-813): the bookings this run sent to review (the first catch-up). */
  reviewNumbers: string[];
  /** HC lane D (D-813): how many times its failures were tried again. */
  retries: number;
  startedAt: string;
  finishedAt: string | null;
  runBy: string | null;
}

type RunRow = typeof hotelNightAudits.$inferSelect;
type Failure = HotelNightAuditDetail["failures"][number];

function runView(row: RunRow): NightAuditRunView {
  const detail: HotelNightAuditDetail = row.detail ?? { noShows: [], failures: [] };
  return {
    id: String(row._id),
    auditNight: row.auditNight,
    trigger: row.trigger,
    status: row.status,
    stays: row.stays,
    nightsPosted: row.nightsPosted,
    noShows: row.noShows,
    noShowNumbers: detail.noShows ?? [],
    failures: (detail.failures ?? []).map((failure) => ({ number: failure.number, error: failure.error, reservationId: failure.reservationId ?? null, step: failure.step ?? null })),
    reviewNumbers: detail.reviews ?? [],
    retries: row.retries ?? 0,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    runBy: row.runBy ? String(row.runBy) : null,
  };
}

/** Who the audit acts as when it marks no-shows: the business itself (every branch), or the desk member who ran it. */
const auditViewer = (actorId: string | null): HotelViewer => ({ userId: actorId ?? "system", permissions: [HOTEL_KEYS.reserve, HOTEL_KEYS.view], scope: { locationIds: null, registerIds: null } });

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

/** A run left `running` this long is taken for a crash and run again. */
const STUCK_AFTER_MS = 60 * 60 * 1000;

/** One in-house stay's nights up to the audited night, in its own transaction (the booking locked). Answers how many were posted. */
async function postStay(stayId: string, auditNight: string, actorId: string | null): Promise<number> {
  return withTransaction("hotel.nightAudit.post", async (tx) => {
    try {
      const [reservation] = await tx.select().from(hotelReservations).where(eq(hotelReservations._id, stayId)).limit(1).for("update");
      if (!reservation || reservation.status !== "in_house") return 0;
      return await postRoomNightsIn(tx, reservation, postBefore(auditNight), actorId);
    } catch (error) {
      retryOnNightLine(error);
    }
  });
}

/** The bookings with an open review (left out of every audit until a member decides). */
async function underReview(): Promise<Set<string>> {
  const rows = await db.select({ id: hotelAuditReviews.reservationId }).from(hotelAuditReviews).where(eq(hotelAuditReviews.status, "open"));
  return new Set(rows.map((row) => String(row.id)));
}

/** Marks one booking a no-show (a day use's slot freed). Answers whether it changed. */
async function noShowOf(booking: { id: string; stayKind: string }, viewer: HotelViewer): Promise<boolean> {
  if (booking.stayKind === "day_use") return markDayUseNoShow(booking.id, viewer);
  await markNoShow(booking.id, {}, viewer);
  return true;
}

interface AuditOptions {
  /** The first catch-up: confirmed bookings more than 3 days past arrival go to review (Q11). */
  firstCatchUp?: boolean;
  /** The shop's business date (the review age counts from it). */
  today?: string;
}

/** Audits `auditNight` into the run record `runId` (claimed by the caller) and finishes it. */
async function auditInto(runId: string, auditNight: string, actorId: string | null, options: AuditOptions): Promise<RunRow> {
  await prepareFolioNumber();
  const settings = await hotelOpsSettings();
  const failures: Failure[] = [];
  const noShows: string[] = [];
  const reviews: string[] = [];
  let stays = 0;
  let nightsPosted = 0;

  const inHouse = await db
    .select({ id: hotelReservations._id, number: hotelReservations.number })
    .from(hotelReservations)
    .where(and(eq(hotelReservations.status, "in_house"), eq(hotelReservations.stayKind, "overnight")));
  for (const stay of inHouse) {
    try {
      nightsPosted += await postStay(stay.id, auditNight, actorId);
      stays += 1;
    } catch (error) {
      failures.push({ number: stay.number, error: messageOf(error), reservationId: String(stay.id), step: "post" });
    }
  }

  const due = await db
    .select({ id: hotelReservations._id, number: hotelReservations.number, status: hotelReservations.status, arrival: hotelReservations.arrival, stayKind: hotelReservations.stayKind })
    .from(hotelReservations)
    .where(and(eq(hotelReservations.status, "confirmed"), lte(hotelReservations.arrival, auditNight)));
  const reviewed = await underReview();
  const viewer = auditViewer(actorId);
  const today = options.today ?? (await shopToday());
  for (const booking of due) {
    if (reviewed.has(String(booking.id))) continue;
    if (!isNoShowAt(booking, auditNight, settings.noShowRule)) continue;
    // Q11: the first catch-up sends a long-stale booking to review instead of marking it.
    if (options.firstCatchUp && staleForReview(booking.arrival, today)) {
      const [made] = await db
        .insert(hotelAuditReviews)
        .values({ _id: newId(), reservationId: booking.id, auditNight, arrival: booking.arrival })
        .onConflictDoNothing({ target: [hotelAuditReviews.reservationId], where: eq(hotelAuditReviews.status, "open") })
        .returning({ id: hotelAuditReviews._id });
      reviewed.add(String(booking.id));
      if (made) reviews.push(booking.number);
      continue;
    }
    try {
      if (await noShowOf(booking, viewer)) noShows.push(booking.number);
    } catch (error) {
      failures.push({ number: booking.number, error: messageOf(error), reservationId: String(booking.id), step: "no_show" });
    }
  }

  const now = new Date();
  const [done] = await db
    .update(hotelNightAudits)
    .set({ status: runStatusOf(failures), stays, nightsPosted, noShows: noShows.length, detail: { noShows, failures: failures.slice(0, 200), reviews }, finishedAt: now, updatedAt: now })
    .where(eq(hotelNightAudits._id, runId))
    .returning();
  return done!;
}

/**
 * Runs the night audit of `auditNight` (see the module comment). The scheduled run passes `trigger: "job"`; a desk run
 * `"desk"` with its member's id. Answers the run. A scheduled night already finished is answered as it is; one left running is
 * finished.
 */
export async function runNightAudit(input: { auditNight: string; trigger: HotelNightAuditTrigger; actorId?: string | null } & AuditOptions): Promise<NightAuditRunView> {
  if (!isDay(input.auditNight)) throw new ValidationError({ night: ["A day as YYYY-MM-DD"] });
  const actorId = input.actorId ?? null;
  let run: RunRow | undefined;
  if (input.trigger === "job") {
    [run] = await db
      .insert(hotelNightAudits)
      .values({ _id: newId(), auditNight: input.auditNight, trigger: "job" })
      .onConflictDoNothing({ target: [hotelNightAudits.auditNight], where: eq(hotelNightAudits.trigger, "job") })
      .returning();
    if (!run) {
      const [existing] = await db.select().from(hotelNightAudits).where(and(eq(hotelNightAudits.auditNight, input.auditNight), eq(hotelNightAudits.trigger, "job"))).limit(1);
      if (!existing) throw new ConflictError("The night audit's run record is missing");
      // HC lane D (D-813): a finished night (failures included: those are retried apart) is left as it is.
      if (existing.status !== "running") return runView(existing);
      run = existing;
    }
  } else {
    [run] = await db.insert(hotelNightAudits).values({ _id: newId(), auditNight: input.auditNight, trigger: "desk", runBy: actorId }).returning();
  }
  return runView(await auditInto(run!._id, input.auditNight, actorId, input));
}

/** HC lane D (D-813): the last night audited (a run done, with or without failures), or null when none ran. */
export async function lastAuditedNight(): Promise<string | null> {
  const [row] = await db
    .select({ night: max(hotelNightAudits.auditNight) })
    .from(hotelNightAudits)
    .where(inArray(hotelNightAudits.status, ["done", "done_with_failures"]));
  return row?.night ?? null;
}

/**
 * HC lane D (D-813, HC-13, Q7): audits every night after the last audited one up to `upTo`, in order (none when up to date).
 * The first catch-up's runs send long-stale confirmed bookings to review (Q11); the business is then marked caught up.
 */
export async function catchUpNightAudits(input: { upTo: string; trigger: HotelNightAuditTrigger; actorId?: string | null; today?: string }): Promise<NightAuditRunView[]> {
  const first = !(await auditCaughtUp());
  const today = input.today ?? (await shopToday());
  const nights = nightsToAudit(await lastAuditedNight(), input.upTo);
  const runs: NightAuditRunView[] = [];
  for (const night of nights) runs.push(await runNightAudit({ auditNight: night, trigger: input.trigger, actorId: input.actorId ?? null, firstCatchUp: first, today }));
  if (first && runs.length) await markAuditCaughtUp();
  return runs;
}

/**
 * HC lane D (D-813, HC-13): tries a `done_with_failures` run's failures again, and only those: a stay's nights posted, a
 * booking's no-show marked (a booking that meanwhile left `in_house` or `confirmed`, or went to review, needs nothing). The
 * run's counts grow by what succeeded; what still fails stays with its new error. Answers the run.
 */
export async function retryNightAuditRun(runId: string, input: { actorId?: string | null } = {}): Promise<NightAuditRunView> {
  const id = idOrNotFound(runId, "Night audit not found");
  const now = new Date();
  const [claimed] = await db
    .update(hotelNightAudits)
    .set({ status: "running", finishedAt: null, updatedAt: now })
    .where(and(eq(hotelNightAudits._id, id), eq(hotelNightAudits.status, "done_with_failures")))
    .returning();
  if (!claimed) {
    const [row] = await db.select().from(hotelNightAudits).where(eq(hotelNightAudits._id, id)).limit(1);
    if (!row) throw new NotFoundError("Night audit not found");
    if (row.status === "running") throw new ConflictError("This night audit is running: try again in a moment");
    return runView(row);
  }
  const actorId = input.actorId ?? null;
  const detail: HotelNightAuditDetail = claimed.detail ?? { noShows: [], failures: [] };
  const settings = await hotelOpsSettings();
  const reviewed = await underReview();
  const viewer = auditViewer(actorId);
  const remaining: Failure[] = [];
  const noShows: string[] = [];
  let stays = 0;
  let nightsPosted = 0;
  await prepareFolioNumber();
  for (const failure of detail.failures ?? []) {
    const [booking] = await db
      .select({ id: hotelReservations._id, number: hotelReservations.number, status: hotelReservations.status, arrival: hotelReservations.arrival, stayKind: hotelReservations.stayKind })
      .from(hotelReservations)
      .where(failure.reservationId ? eq(hotelReservations._id, failure.reservationId) : eq(hotelReservations.number, failure.number))
      .limit(1);
    if (!booking) continue;
    const step = failure.step ?? (booking.status === "in_house" ? "post" : "no_show");
    try {
      if (step === "post") {
        if (booking.status !== "in_house" || booking.stayKind !== "overnight") continue;
        nightsPosted += await postStay(booking.id, claimed.auditNight, actorId);
        stays += 1;
      } else {
        if (reviewed.has(String(booking.id)) || !isNoShowAt(booking, claimed.auditNight, settings.noShowRule)) continue;
        if (await noShowOf(booking, viewer)) noShows.push(booking.number);
      }
    } catch (error) {
      remaining.push({ number: booking.number, error: messageOf(error), reservationId: String(booking.id), step });
    }
  }
  const finished = new Date();
  const [done] = await db
    .update(hotelNightAudits)
    .set({
      status: runStatusOf(remaining),
      stays: claimed.stays + stays,
      nightsPosted: claimed.nightsPosted + nightsPosted,
      noShows: claimed.noShows + noShows.length,
      detail: { noShows: [...(detail.noShows ?? []), ...noShows], failures: remaining, reviews: detail.reviews ?? [] },
      retries: sql`${hotelNightAudits.retries} + 1`,
      finishedAt: finished,
      updatedAt: finished,
    })
    .where(eq(hotelNightAudits._id, claimed._id))
    .returning();
  return runView(done!);
}

/** HC lane D (D-813): the job tries failed runs again (oldest first, each up to three times). Answers the runs tried. */
export async function retryFailedRuns(limit = 10): Promise<NightAuditRunView[]> {
  const rows = await db
    .select()
    .from(hotelNightAudits)
    .where(eq(hotelNightAudits.status, "done_with_failures"))
    .orderBy(asc(hotelNightAudits.auditNight), asc(hotelNightAudits._id))
    .limit(limit * 3);
  const out: NightAuditRunView[] = [];
  for (const row of rows.filter(jobMayRetry).slice(0, limit)) {
    try {
      out.push(await retryNightAuditRun(row._id));
    } catch (error) {
      console.error(`[hotel] the night audit of ${row.auditNight} was not retried:`, error);
    }
  }
  return out;
}

/** HC lane D (D-813): a run left `running` for an hour (a crash) is run again whole into the same record. Answers the runs finished. */
export async function resumeStuckRuns(now: Date = new Date()): Promise<NightAuditRunView[]> {
  const before = new Date(now.getTime() - STUCK_AFTER_MS);
  const stuck = await db.select().from(hotelNightAudits).where(and(eq(hotelNightAudits.status, "running"), lt(hotelNightAudits.updatedAt, before))).orderBy(asc(hotelNightAudits.auditNight)).limit(10);
  const out: NightAuditRunView[] = [];
  for (const row of stuck) {
    const [claimed] = await db
      .update(hotelNightAudits)
      .set({ updatedAt: now })
      .where(and(eq(hotelNightAudits._id, row._id), eq(hotelNightAudits.status, "running"), lt(hotelNightAudits.updatedAt, before)))
      .returning();
    if (!claimed) continue;
    out.push(runView(await auditInto(claimed._id, claimed.auditNight, claimed.runBy ? String(claimed.runBy) : null, {})));
  }
  return out;
}

/** The latest night audit runs (any front-desk reader), newest first. */
export async function nightAuditRuns(query: { limit?: number }, viewer: HotelViewer): Promise<NightAuditRunView[]> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const limit = query.limit !== undefined && wholeIn(query.limit, 1, 100) ? query.limit : 30;
  const rows = await db.select().from(hotelNightAudits).orderBy(desc(hotelNightAudits.auditNight), desc(hotelNightAudits._id)).limit(limit);
  return rows.map(runView);
}

/** One run (any front-desk reader). */
export async function readNightAuditRun(id: string, viewer: HotelViewer): Promise<NightAuditRunView> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const [row] = await db.select().from(hotelNightAudits).where(eq(hotelNightAudits._id, String(id).toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Night audit not found");
  return runView(row);
}

/** The latest night whose audit is due now on the shop's clock (the hotel's audit hour). */
async function closableNow(now: Date = new Date()): Promise<string> {
  const [settings, clock] = await Promise.all([hotelOpsSettings(), shopClock(now)]);
  return latestClosableNight({ day: clock.day, hour: Math.floor(clock.minute / 60) }, settings.auditHour);
}

/**
 * The desk runs the night audit now (`hotel.front_desk` or `hotel.folio`). HC lane D (D-813): every night not audited yet is
 * audited first, in order, up to the night it names (not after today's) or, none named, the latest night due now; a night
 * already audited that it names is audited again (nothing posts twice). Answers the last run. Audited (`hotelNightAudit`).
 */
export async function runNightAuditNow(input: { night?: string | null }, actor: HotelActor): Promise<NightAuditRunView> {
  requireDesk(actor.viewer, [FRONT_DESK_KEYS.frontDesk, FRONT_DESK_KEYS.folio]);
  const today = await shopToday();
  let night: string;
  if (input.night !== undefined && input.night !== null) {
    if (!isDay(input.night)) throw new ValidationError({ night: ["A day as YYYY-MM-DD"] });
    if (input.night > today) throw new ValidationError({ night: ["Tonight or an earlier night"] });
    night = input.night;
  } else {
    night = await closableNow();
  }
  const actorId = actorIdOf(actor.viewer);
  const runs = await catchUpNightAudits({ upTo: night, trigger: "desk", actorId, today });
  // A night already audited (the catch-up had nothing up to it) is audited again on its own.
  if (runs.at(-1)?.auditNight !== night) runs.push(await runNightAudit({ auditNight: night, trigger: "desk", actorId, today }));
  const run = runs.at(-1)!;
  for (const entry of runs) {
    await audit(actor.audit, { action: "CREATE", resource: "hotelNightAudit", resourceId: entry.id, resourceName: `Night of ${entry.auditNight}`, metadata: { stays: entry.stays, nightsPosted: entry.nightsPosted, noShows: entry.noShows, failures: entry.failures.length, reviews: entry.reviewNumbers.length } });
  }
  return run;
}

/** HC lane D (D-813): the desk tries a run's failures again (`hotel.front_desk` or `hotel.folio`). Audited (`hotelNightAudit`). */
export async function retryNightAuditNow(runId: string, actor: HotelActor): Promise<NightAuditRunView> {
  requireDesk(actor.viewer, [FRONT_DESK_KEYS.frontDesk, FRONT_DESK_KEYS.folio]);
  const run = await retryNightAuditRun(runId, { actorId: actorIdOf(actor.viewer) });
  await audit(actor.audit, { action: "UPDATE", resource: "hotelNightAudit", resourceId: run.id, resourceName: `Night of ${run.auditNight}`, metadata: { event: "retried", status: run.status, failures: run.failures.length, retries: run.retries } });
  return run;
}

export interface NightAuditStatus {
  /** The last night audited (a run done, with or without failures), or null. */
  lastNight: string | null;
  lastRun: NightAuditRunView | null;
  /** The latest night whose audit is due now. */
  dueNight: string;
  /** Nights not audited yet up to the due night (0: up to date). */
  behind: number;
  /** Runs whose failures wait for a retry. */
  failedRuns: number;
  /** Bookings waiting in review. */
  openReviews: number;
  /**
   * Hotel port T2 (B7): Posify has no scheduler of its own; the scheduled audit runs only when an outside cron calls
   * `/api/cron/port-jobs`. Its last call, and `stale` when it never ran or not for 26 hours (docs/hotel-port/cron.md).
   */
  scheduler: { lastRunAt: string | null; stale: boolean };
}

/** Hotel port T2 (B7): the scheduled jobs count as not running after 26 hours without a port-jobs call. */
const SCHEDULER_STALE_MS = 26 * 60 * 60 * 1000;

async function schedulerStanding(now: Date = new Date()): Promise<NightAuditStatus["scheduler"]> {
  try {
    const [row] = await db.select({ lastRunAt: cronRuns.lastRunAt }).from(cronRuns).where(eq(cronRuns.job, "port-jobs")).limit(1);
    const last = row?.lastRunAt ? new Date(row.lastRunAt) : null;
    return { lastRunAt: last ? last.toISOString() : null, stale: !last || now.getTime() - last.getTime() > SCHEDULER_STALE_MS };
  } catch {
    return { lastRunAt: null, stale: false };
  }
}

/** Hotel port T2 (B10): the shop's day of its first room (null: no room yet), where "behind" starts when nothing was audited. */
async function firstRoomNight(): Promise<string | null> {
  const [row] = await db.select({ at: min(hotelRooms.createdAt) }).from(hotelRooms);
  if (!row?.at) return null;
  return (await shopClock(new Date(row.at))).day;
}

/** HC lane D (D-813, HC-13): where the night audit stands, for Hotel › Today and the front desk (any front-desk reader). */
export async function nightAuditStatus(viewer: HotelViewer): Promise<NightAuditStatus> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const [lastNight, dueNight, scheduler] = await Promise.all([lastAuditedNight(), closableNow(), schedulerStanding()]);
  const firstNight = lastNight ? null : await firstRoomNight();
  const [last] = await db
    .select()
    .from(hotelNightAudits)
    .where(inArray(hotelNightAudits.status, ["done", "done_with_failures"]))
    .orderBy(desc(hotelNightAudits.auditNight), desc(hotelNightAudits._id))
    .limit(1);
  const [failed] = await db.select({ n: sql<number>`count(*)::int` }).from(hotelNightAudits).where(eq(hotelNightAudits.status, "done_with_failures"));
  const [reviews] = await db.select({ n: sql<number>`count(*)::int` }).from(hotelAuditReviews).where(eq(hotelAuditReviews.status, "open"));
  return { lastNight, lastRun: last ? runView(last) : null, dueNight, behind: nightsBehindSince(lastNight, dueNight, firstNight), failedRuns: Number(failed?.n ?? 0), openReviews: Number(reviews?.n ?? 0), scheduler };
}
