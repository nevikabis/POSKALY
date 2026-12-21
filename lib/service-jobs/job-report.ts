import { and, eq, gte, inArray, isNull, lt, lte, notInArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { jobLines, jobTimers, jobVisits, serviceJobs, users as staff, type JobPriority } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { money4 } from "./job-rules";

/**
 * CG3 W3-T5 (G8.5; SV23, F8.8, F9.3): the jobs report (service levels met, turnaround, each technician's work) and the two
 * daily sweeps: the SLA breach flag on open jobs past their due time, and the Missed mark on planned visits whose window ended
 * with no check-in. Both sweeps are idempotent; the tenant job (`runTenant`) that calls them is W3-J's line (join note).
 */

export interface JobsReportParams {
  scope: LocationScope;
  from: Date;
  to: Date;
  locationId?: string | null;
  technicianId?: string | null;
  priority?: JobPriority | null;
}

export interface JobsReport {
  closed: number;
  onTime: number;
  /** Percent, 0 to 100, one decimal; null with nothing closed. */
  onTimePercent: number | null;
  breached: number;
  /** Days, one decimal; null with nothing closed. */
  averageTurnaroundDays: number | null;
  weeks: Array<{ weekStart: string; closed: number; averageDays: number }>;
  /** The service level to draw as the target line: the normal-priority hours as days. */
  technicians: Array<{ technicianId: string | null; name: string; jobs: number; onTimePercent: number | null; averageTurnaroundDays: number | null; hoursLogged: number; labour: number; parts: number; commission: number | null }>;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

function weekStartOf(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

export async function jobsReport(params: JobsReportParams): Promise<JobsReport> {
  const db = getDb();
  const where = [eq(serviceJobs.stage, "collected"), gte(serviceJobs.collectedAt, params.from), lte(serviceJobs.collectedAt, params.to)];
  if (params.scope.locationIds !== null) where.push(inArray(serviceJobs.locationId, params.scope.locationIds.length ? [...params.scope.locationIds] : ["0".repeat(24)]));
  if (params.locationId && canAccessLocation(params.scope, params.locationId)) where.push(eq(serviceJobs.locationId, params.locationId.toLowerCase()));
  if (params.technicianId) where.push(eq(serviceJobs.technicianId, params.technicianId.toLowerCase()));
  if (params.priority) where.push(eq(serviceJobs.priority, params.priority));
  const jobs = await db
    .select({ id: serviceJobs._id, technicianId: serviceJobs.technicianId, createdAt: serviceJobs.createdAt, collectedAt: serviceJobs.collectedAt, dueAt: serviceJobs.dueAt, breachedAt: serviceJobs.slaBreachedAt })
    .from(serviceJobs)
    .where(and(...where))
    .limit(5000);
  const ids = jobs.map((job) => job.id);
  const lines = ids.length ? await db.select({ jobId: jobLines.jobId, kind: jobLines.kind, qty: jobLines.qty, unitPrice: jobLines.unitPrice }).from(jobLines).where(inArray(jobLines.jobId, ids)) : [];
  const timers = ids.length ? await db.select({ jobId: jobTimers.jobId, startedAt: jobTimers.startedAt, endedAt: jobTimers.endedAt }).from(jobTimers).where(and(inArray(jobTimers.jobId, ids))) : [];
  const names = new Map((await db.select({ id: staff.id, name: staff.name }).from(staff)).map((row) => [row.id, row.name]));

  const onTimeOf = (job: (typeof jobs)[number]) => !job.dueAt || (job.collectedAt !== null && job.collectedAt.getTime() <= job.dueAt.getTime());
  const daysOf = (job: (typeof jobs)[number]) => (job.collectedAt!.getTime() - job.createdAt.getTime()) / 86_400_000;
  const labourOf = new Map<string, number>();
  const partsOf = new Map<string, number>();
  for (const line of lines) {
    const target = line.kind === "part" ? partsOf : labourOf;
    target.set(line.jobId, (target.get(line.jobId) ?? 0) + line.qty * line.unitPrice);
  }
  const hoursOf = new Map<string, number>();
  for (const timer of timers) if (timer.endedAt) hoursOf.set(timer.jobId, (hoursOf.get(timer.jobId) ?? 0) + (timer.endedAt.getTime() - timer.startedAt.getTime()) / 3_600_000);

  const group = (key: string | null) => jobs.filter((job) => (job.technicianId ?? null) === key);
  const stats = (list: typeof jobs) => ({
    jobs: list.length,
    onTimePercent: list.length ? round1((list.filter(onTimeOf).length / list.length) * 100) : null,
    averageTurnaroundDays: list.length ? round1(list.reduce((sum, job) => sum + daysOf(job), 0) / list.length) : null,
  });
  const weekMap = new Map<string, { closed: number; days: number }>();
  for (const job of jobs) {
    const key = weekStartOf(job.collectedAt!);
    const entry = weekMap.get(key) ?? { closed: 0, days: 0 };
    entry.closed += 1;
    entry.days += daysOf(job);
    weekMap.set(key, entry);
  }
  const technicianIds = [...new Set(jobs.map((job) => job.technicianId ?? null))];
  const technicians = technicianIds.map((technicianId) => {
    const list = group(technicianId);
    return {
      technicianId,
      name: technicianId ? (names.get(technicianId) ?? "Unknown") : "Unassigned",
      ...stats(list),
      hoursLogged: round1(list.reduce((sum, job) => sum + (hoursOf.get(job.id) ?? 0), 0)),
      labour: money4(list.reduce((sum, job) => sum + (labourOf.get(job.id) ?? 0), 0)),
      parts: money4(list.reduce((sum, job) => sum + (partsOf.get(job.id) ?? 0), 0)),
      commission: null as number | null,
    };
  });
  const all = stats(jobs);
  return {
    closed: jobs.length,
    onTime: jobs.filter(onTimeOf).length,
    onTimePercent: all.onTimePercent,
    breached: jobs.filter((job) => !onTimeOf(job) || job.breachedAt).length,
    averageTurnaroundDays: all.averageTurnaroundDays,
    weeks: [...weekMap].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, v]) => ({ weekStart, closed: v.closed, averageDays: round1(v.days / v.closed) })),
    technicians: technicians.sort((a, b) => b.jobs - a.jobs),
  };
}

/** F8.8: open jobs past their due time get the breach flag (once); the stage does not change. Returns how many were flagged. */
export async function flagBreachedJobs(now: Date = new Date()): Promise<number> {
  const rows = await getDb()
    .update(serviceJobs)
    .set({ slaBreachedAt: now })
    .where(and(isNull(serviceJobs.slaBreachedAt), lt(serviceJobs.dueAt, now), notInArray(serviceJobs.stage, ["collected", "cancelled"])))
    .returning({ id: serviceJobs._id });
  return rows.length;
}

/** F9.3: a planned visit whose window ended with no check-in is Missed. */
export async function markMissedVisits(now: Date = new Date()): Promise<number> {
  return withTransaction("service-job.visits.missed", async (tx) => {
    const rows = await tx
      .update(jobVisits)
      .set({ status: "missed" })
      .where(and(eq(jobVisits.status, "planned"), isNull(jobVisits.checkedInAt), lt(jobVisits.endsAt, now)))
      .returning({ id: jobVisits._id });
    return rows.length;
  });
}

