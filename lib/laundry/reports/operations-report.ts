import { and, eq, gte, inArray, isNotNull, lte, ne, sql, type Column, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  LAUNDRY_COMPLAINT_KINDS,
  LAUNDRY_DEPARTMENTS,
  LAUNDRY_FAIL_REASONS,
  laundryBatches,
  laundryBatchGarments,
  laundryComplaints,
  laundryErrandAttempts,
  laundryErrands,
  laundryGarments,
  laundryGarmentStages,
  laundryQcChecks,
  type LaundryComplaintKind,
  type LaundryDepartment,
  type LaundryFailReason,
} from "@/lib/pg/schema";
import { canAccessLocation } from "../../access/scope";
import { NotFoundError, ValidationError } from "../../api/errors";
import { addDays, businessDay, dayEnd, dayStart, isDay, resolveTimeZone } from "../../dates/business-time";
import type { JobActor } from "../../service-jobs/job-actor";
import { getSettingsLean } from "../../settings/settings-store";
import { idOrNotFound } from "../laundry-access";
import { batchCosts, percentOf, timeByDepartment, turnaroundByService } from "./report-rules";

/**
 * BT Wave 2 Lane L2 (D-783, 11-laundry.md "Operations reports"): a laundry's operations over a period, for one branch or every
 * branch the person works at. Read from what the work already wrote: the garments (in, out), their stages (time per
 * department), the QC checks, the batches (chemical cost per garment and per kg), the complaints, and the pickups and
 * drop-offs. The period is business days in the shop's time zone (both days counted, at most 366); the default the last 30
 * days to today.
 *
 *   received           garments taken in during the period (not voided)
 *   handed over        garments handed over during the period; turnaround = intake → hand over, hours, per service
 *   time per dept      stage passes that left the department during the period, minutes inside
 *   rewash rate        of the garments out, those rewashed at least once
 *   QC fail rate       of the checks during the period, those failed
 *   batches            started during the period (running, done or failed): chemical cost, per garment, per kg
 *   complaints         opened during the period by kind; compensation paid = settled during the period
 *   deliveries         drop-offs and pickups done during the period; failed tries during the period by reason
 *
 * The figures are sums of rows the person can see (RLS keeps the business; the branch scope keeps their branches).
 */

export interface OperationsReport {
  fromDay: string;
  toDay: string;
  locationId: string | null;
  garments: { received: number; handedOver: number; inProcessNow: number; rewashed: number; rewashRate: number };
  turnaround: Array<{ service: string; garments: number; averageHours: number | null }>;
  departments: Array<{ department: LaundryDepartment; passes: number; averageMinutes: number | null; totalMinutes: number }>;
  qc: { checks: number; failed: number; failRate: number };
  batches: { batches: number; failed: number; garments: number; kg: number; cost: number; costPerGarment: number | null; costPerKg: number | null };
  complaints: { opened: number; byKind: Record<LaundryComplaintKind, number>; settled: number; compensationPaid: number; payout: number; storeCredit: number };
  deliveries: { deliveriesDone: number; pickupsDone: number; failedAttempts: number; failedByReason: Record<LaundryFailReason, number>; charges: number };
}

const MAX_DAYS = 366;

async function shopTimeZone(): Promise<string> {
  const settings = await getSettingsLean();
  return resolveTimeZone((settings as { general?: { timezone?: unknown } }).general?.timezone);
}

/** The branches the report covers: the one asked (in scope, else 404), else the person's (null: every branch). */
function branchFilter(locationId: string | null, actor: JobActor): string[] | null {
  if (locationId) {
    if (!canAccessLocation(actor.scope, locationId)) throw new NotFoundError("Branch");
    return [locationId];
  }
  return actor.scope.locationIds ? [...actor.scope.locationIds] : null;
}

export async function operationsReport(query: { fromDay?: string | null; toDay?: string | null; locationId?: string | null }, actor: JobActor, now: Date = new Date()): Promise<OperationsReport> {
  const zone = await shopTimeZone();
  const today = businessDay(now, zone);
  const to = query.toDay ?? today;
  const from = query.fromDay ?? addDays(to, -29);
  if (!isDay(from)) throw new ValidationError({ fromDay: ["A day: YYYY-MM-DD"] });
  if (!isDay(to)) throw new ValidationError({ toDay: ["A day: YYYY-MM-DD"] });
  if (from > to) throw new ValidationError({ toDay: ["On or after the first day"] });
  if (addDays(from, MAX_DAYS - 1) < to) throw new ValidationError({ fromDay: [`At most ${MAX_DAYS} days`] });
  const start = dayStart(from, zone);
  const end = dayEnd(to, zone);
  const locationId = query.locationId ? idOrNotFound(query.locationId, "Branch") : null;
  const branches = branchFilter(locationId, actor);
  if (branches && branches.length === 0) return emptyReport(from, to, locationId);
  const db = getDb();
  const at = (conditions: SQL[], column: Column): SQL[] => (branches ? [...conditions, inArray(column, branches)] : conditions);

  // Garments in and out, turnaround, rewash.
  const [inRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(laundryGarments)
    .where(and(...at([ne(laundryGarments.status, "void"), gte(laundryGarments.createdAt, start), lte(laundryGarments.createdAt, end)], laundryGarments.locationId)));
  const outRows = await db
    .select({ service: laundryGarments.service, hours: sql<number>`extract(epoch from (${laundryGarments.deliveredAt} - ${laundryGarments.createdAt})) / 3600.0`, rewashCount: laundryGarments.rewashCount })
    .from(laundryGarments)
    .where(and(...at([eq(laundryGarments.status, "delivered"), isNotNull(laundryGarments.deliveredAt), gte(laundryGarments.deliveredAt, start), lte(laundryGarments.deliveredAt, end)], laundryGarments.locationId)));
  const [processRow] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(laundryGarments)
    .where(and(...at([inArray(laundryGarments.status, ["received", "in_process", "ready"])], laundryGarments.locationId)));
  const rewashed = outRows.filter((row) => Number(row.rewashCount) > 0).length;

  // Time per department: passes that left during the period.
  const stageRows = await db
    .select({ department: laundryGarmentStages.department, minutes: sql<number>`extract(epoch from (${laundryGarmentStages.outAt} - ${laundryGarmentStages.inAt})) / 60.0` })
    .from(laundryGarmentStages)
    .innerJoin(laundryGarments, eq(laundryGarments._id, laundryGarmentStages.garmentId))
    .where(and(...at([isNotNull(laundryGarmentStages.outAt), gte(laundryGarmentStages.outAt, start), lte(laundryGarmentStages.outAt, end)], laundryGarments.locationId)));

  // QC.
  const [qcRow] = await db
    .select({ checks: sql<number>`count(*)::int`, failed: sql<number>`count(*) filter (where ${laundryQcChecks.result} = 'fail')::int` })
    .from(laundryQcChecks)
    .innerJoin(laundryGarments, eq(laundryGarments._id, laundryQcChecks.garmentId))
    .where(and(...at([gte(laundryQcChecks.at, start), lte(laundryQcChecks.at, end)], laundryGarments.locationId)));

  // Batches started during the period.
  const batchRows = await db
    .select({
      status: laundryBatches.status,
      cost: laundryBatches.chemicalCost,
      loadKg: laundryBatches.loadKg,
      garments: sql<number>`(select count(*)::int from ${laundryBatchGarments} where ${laundryBatchGarments.batchId} = ${laundryBatches._id})`,
    })
    .from(laundryBatches)
    .where(and(...at([inArray(laundryBatches.status, ["running", "done", "failed"]), isNotNull(laundryBatches.startedAt), gte(laundryBatches.startedAt, start), lte(laundryBatches.startedAt, end)], laundryBatches.locationId)));
  const costs = batchCosts(batchRows.map((row) => ({ cost: Number(row.cost), garments: Number(row.garments), loadKg: row.loadKg === null ? null : Number(row.loadKg) })));

  // Complaints.
  const openedRows = await db
    .select({ kind: laundryComplaints.kind, n: sql<number>`count(*)::int` })
    .from(laundryComplaints)
    .where(and(...at([gte(laundryComplaints.createdAt, start), lte(laundryComplaints.createdAt, end)], laundryComplaints.locationId)))
    .groupBy(laundryComplaints.kind);
  const settledRows = await db
    .select({ settlement: laundryComplaints.settlement, n: sql<number>`count(*)::int`, paid: sql<string>`coalesce(sum(${laundryComplaints.compensation}), 0)::text` })
    .from(laundryComplaints)
    .where(and(...at([eq(laundryComplaints.status, "settled"), isNotNull(laundryComplaints.decidedAt), gte(laundryComplaints.decidedAt, start), lte(laundryComplaints.decidedAt, end)], laundryComplaints.locationId)))
    .groupBy(laundryComplaints.settlement);
  const byKind = Object.fromEntries(LAUNDRY_COMPLAINT_KINDS.map((kind) => [kind, 0])) as Record<LaundryComplaintKind, number>;
  for (const row of openedRows) byKind[row.kind] = Number(row.n);
  const paidOf = (settlement: string) => Number(settledRows.find((row) => row.settlement === settlement)?.paid ?? 0);

  // Pickups and drop-offs.
  const doneRows = await db
    .select({ kind: laundryErrands.kind, n: sql<number>`count(*)::int`, charges: sql<string>`coalesce(sum(${laundryErrands.charge}), 0)::text` })
    .from(laundryErrands)
    .where(and(...at([eq(laundryErrands.status, "done"), isNotNull(laundryErrands.doneAt), gte(laundryErrands.doneAt, start), lte(laundryErrands.doneAt, end)], laundryErrands.locationId)))
    .groupBy(laundryErrands.kind);
  const failedRows = await db
    .select({ reason: laundryErrandAttempts.reason, n: sql<number>`count(*)::int` })
    .from(laundryErrandAttempts)
    .innerJoin(laundryErrands, eq(laundryErrands._id, laundryErrandAttempts.errandId))
    .where(and(...at([eq(laundryErrandAttempts.outcome, "failed"), gte(laundryErrandAttempts.at, start), lte(laundryErrandAttempts.at, end)], laundryErrands.locationId)))
    .groupBy(laundryErrandAttempts.reason);
  const failedByReason = Object.fromEntries(LAUNDRY_FAIL_REASONS.map((reason) => [reason, 0])) as Record<LaundryFailReason, number>;
  for (const row of failedRows) if (row.reason) failedByReason[row.reason] = Number(row.n);

  const garmentsOut = outRows.length;
  const checks = Number(qcRow?.checks ?? 0);
  const failed = Number(qcRow?.failed ?? 0);
  return {
    fromDay: from,
    toDay: to,
    locationId,
    garments: { received: Number(inRow?.n ?? 0), handedOver: garmentsOut, inProcessNow: Number(processRow?.n ?? 0), rewashed, rewashRate: percentOf(rewashed, garmentsOut) },
    turnaround: turnaroundByService(outRows.map((row) => ({ service: row.service, hours: Number(row.hours) }))),
    departments: timeByDepartment(stageRows.map((row) => ({ department: row.department, minutes: Number(row.minutes) })), LAUNDRY_DEPARTMENTS),
    qc: { checks, failed, failRate: percentOf(failed, checks) },
    batches: { ...costs, failed: batchRows.filter((row) => row.status === "failed").length },
    complaints: {
      opened: openedRows.reduce((sum, row) => sum + Number(row.n), 0),
      byKind,
      settled: settledRows.reduce((sum, row) => sum + Number(row.n), 0),
      compensationPaid: Math.round((paidOf("payout") + paidOf("store_credit")) * 10_000) / 10_000,
      payout: paidOf("payout"),
      storeCredit: paidOf("store_credit"),
    },
    deliveries: {
      deliveriesDone: Number(doneRows.find((row) => row.kind === "delivery")?.n ?? 0),
      pickupsDone: Number(doneRows.find((row) => row.kind === "pickup")?.n ?? 0),
      failedAttempts: failedRows.reduce((sum, row) => sum + Number(row.n), 0),
      failedByReason,
      charges: Math.round(doneRows.reduce((sum, row) => sum + Number(row.charges), 0) * 10_000) / 10_000,
    },
  };
}

function emptyReport(from: string, to: string, locationId: string | null): OperationsReport {
  return {
    fromDay: from,
    toDay: to,
    locationId,
    garments: { received: 0, handedOver: 0, inProcessNow: 0, rewashed: 0, rewashRate: 0 },
    turnaround: [],
    departments: [],
    qc: { checks: 0, failed: 0, failRate: 0 },
    batches: { batches: 0, failed: 0, garments: 0, kg: 0, cost: 0, costPerGarment: null, costPerKg: null },
    complaints: { opened: 0, byKind: Object.fromEntries(LAUNDRY_COMPLAINT_KINDS.map((kind) => [kind, 0])) as Record<LaundryComplaintKind, number>, settled: 0, compensationPaid: 0, payout: 0, storeCredit: 0 },
    deliveries: { deliveriesDone: 0, pickupsDone: 0, failedAttempts: 0, failedByReason: Object.fromEntries(LAUNDRY_FAIL_REASONS.map((reason) => [reason, 0])) as Record<LaundryFailReason, number>, charges: 0 },
  };
}
