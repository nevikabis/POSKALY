import "server-only";

import { and, eq, isNull, lt, or } from "drizzle-orm";
import * as z from "zod";
import { getLocaleDirection } from "@/config/i18n.config";
import { resolvePermissions, hasPermission } from "@/lib/access/permissions";
import { fileLocale, serverTranslate } from "@/lib/accounting/statements/statement-request";
import { users, reportSchedules } from "@/lib/pg/schema";
import { db } from "@/lib/pg/client";
import { readLiveSessionUser } from "@/lib/auth/live-session";
import { reportEntry, isReportKey } from "@/lib/reports/report-catalog";
import { runReport } from "@/lib/reports/run-report";
import { reportToDocument } from "@/lib/reports/report-document";
import { reportTranslator } from "@/lib/reports/report-text";
import { formatInstant } from "@/lib/reports/report-format";
import { csvFromDocument } from "@/lib/exports/csv";
import { printHtmlToPdf } from "@/lib/exports/chrome-pdf";
import { reportHtml } from "@/lib/exports/report-html";
import { sendEmailWithOutcome } from "@/lib/email/email";
import { businessDay } from "@/lib/dates/business-time";
import { REPORT_SCHEDULE_FORMATS, REPORT_SCHEDULE_PERIODS, type ReportScheduleFrequency } from "@/lib/reports/report-schedule-values";

const FrequencySchema = z.discriminatedUnion("every", [
  z.object({ every: z.literal("day") }),
  z.object({ every: z.literal("week"), weekday: z.number().int().min(0).max(6) }),
  z.object({ every: z.literal("month"), day: z.number().int().min(1).max(31) }),
]);

export const ReportScheduleInputSchema = z.object({
  reportKey: z.string().refine(isReportKey, "Unknown report"),
  filters: z.record(z.string(), z.unknown()).default({}),
  period: z.enum(REPORT_SCHEDULE_PERIODS),
  frequency: FrequencySchema,
  hour: z.number().int().min(0).max(23),
  recipientUserIds: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).min(1).max(100),
  format: z.enum(REPORT_SCHEDULE_FORMATS),
  isActive: z.boolean().default(true),
});
export type ReportScheduleInput = z.infer<typeof ReportScheduleInputSchema>;

export async function listReportSchedules() {
  return db.select().from(reportSchedules).orderBy(reportSchedules.createdAt);
}

export async function createReportSchedule(input: ReportScheduleInput, creatorId: string) {
  const entry = reportEntry(input.reportKey);
  const [row] = await db.insert(reportSchedules).values({ ...input, createdBy: creatorId }).returning();
  return { ...row!, reportPermission: entry.permission };
}

function due(frequency: ReportScheduleFrequency, day: string) {
  const date = new Date(`${day}T12:00:00Z`);
  if (frequency.every === "day") return true;
  if (frequency.every === "week") return date.getUTCDay() === frequency.weekday;
  return date.getUTCDate() === frequency.day;
}

function periodParams(period: string) {
  if (period === "yesterday") return { period: "yesterday" };
  if (period === "last_week") return { period: "last_7_days" };
  return { period: "last_month" };
}

/** P49: runs each attachment with the recipient's current permissions and branch scope. */
export async function runDueReportSchedules(now = new Date()) {
  const clock = await (await import("@/lib/reports/report-context")).reportClock(now);
  const day = businessDay(now, clock.timezone);
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: clock.timezone, hour: "2-digit", hourCycle: "h23" }).format(now));
  const schedules = await db.select().from(reportSchedules).where(and(eq(reportSchedules.isActive, true), eq(reportSchedules.hour, hour)));
  let sent = 0;
  for (const schedule of schedules) {
    if (!isReportKey(schedule.reportKey) || !due(schedule.frequency as ReportScheduleFrequency, day)) continue;
    // One row per hour makes an overlapping cron harmless; all recipients share the schedule's run.
    const claimed = await db.update(reportSchedules).set({ lastSentAt: now, updatedAt: now }).where(and(eq(reportSchedules._id, schedule._id), or(isNull(reportSchedules.lastSentAt), lt(reportSchedules.lastSentAt, new Date(now.getTime() - 55 * 60 * 1000))))).returning({ id: reportSchedules._id });
    if (!claimed.length) continue;
    const entry = reportEntry(schedule.reportKey);
    for (const recipientId of schedule.recipientUserIds) {
      const live = await readLiveSessionUser({ userId: recipientId, sessionId: "" });
      if (!live || live.status !== "active") continue;
      const permissions = resolvePermissions(live);
      if (!hasPermission(permissions, entry.permission, entry.permissionMode)) continue;
      const [address] = await db.select({ email: users.email, preferences: users.preferences, name: users.name }).from(users).where(eq(users.id, recipientId)).limit(1);
      if (!address?.email) continue;
      const params = new URLSearchParams({ ...Object.fromEntries(Object.entries(schedule.filters).filter(([, v]) => typeof v === "string").map(([k, v]) => [k, v as string])), ...periodParams(schedule.period) });
      const user = { id: recipientId, name: live.name, email: live.email, isOwner: live.isOwner, permissions, locationIds: live.locationIds, registerIds: live.registerIds };
      const { result } = await runReport(schedule.reportKey, params, user, 10_000);
      const locale = fileLocale(address.preferences?.language);
      const t = reportTranslator(await serverTranslate(locale));
      const doc = reportToDocument(result, { t, locale, timezone: clock.timezone, direction: getLocaleDirection(locale), businessName: clock.businessName, branchName: null, generatedAt: formatInstant(now.toISOString(), locale, clock.timezone) });
      const filename = `${doc.filename}.${schedule.format}`;
      const content = schedule.format === "csv"
        ? Buffer.from(`\uFEFF${csvFromDocument(doc)}`)
        : await printHtmlToPdf(reportHtml(doc), { landscape: entry.landscape, direction: doc.direction, footerText: [doc.business, doc.title].filter(Boolean).join(" · ") });
      const outcome = await sendEmailWithOutcome({ to: address.email, subject: `${clock.businessName}: ${doc.title}`, html: `<p>${doc.title}</p>`, attachments: [{ filename, content, contentType: schedule.format === "csv" ? "text/csv" : "application/pdf" }], category: "report", dedupeKey: `report_schedule:${schedule._id}:${day}:${recipientId}` });
      if (outcome.sent) sent += 1;
    }
  }
  return { schedules: schedules.length, sent };
}
