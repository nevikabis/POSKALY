import "server-only";

import { and, desc, eq, inArray } from "drizzle-orm";
import * as z from "zod";
import { NotFoundError } from "@/lib/api/errors";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AuditContext } from "@/lib/audit";
import { isValidId } from "@/lib/ids";
import { POSTED_RUN_STATUSES, type EmployeePayslipRow } from "@/lib/hr/pay-runs";
import { payRunRecordById } from "@/lib/hr/pay-run-records";
import { payslipPdf } from "@/lib/hr/payslip";
import { getDb } from "@/lib/pg/client";
import { employees, payRunLines, payRuns } from "@/lib/pg/schema";

/**
 * My work → Payslips (docs/HRM_PLAN.md P29, P32): the signed-in person's own
 * payslips, one per approved pay run they were on, each as a PDF. No
 * permission: their HR file is found by the session (`employees.user_id`);
 * a line id that is not theirs reads as not there.
 */

export const MyPayslipQuerySchema = z.object({ locale: z.string().max(10).optional() });

async function myEmployeeId(userId: string): Promise<string> {
  const [row] = await getDb().select({ _id: employees._id }).from(employees).where(eq(employees.userId, userId)).limit(1);
  if (!row) throw new NotFoundError("HR file");
  return row._id;
}

export interface MyPayslips {
  currency: string;
  items: EmployeePayslipRow[];
}

/** Their payslips, newest first. */
export async function myPayslips(userId: string): Promise<MyPayslips> {
  const employeeId = await myEmployeeId(userId);
  const { currency } = await accountingContext();
  const rows = await getDb()
    .select({ line: payRunLines, run: payRuns })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(and(eq(payRunLines.employeeId, employeeId), eq(payRunLines.active, true), inArray(payRuns.status, [...POSTED_RUN_STATUSES])))
    .orderBy(desc(payRuns.periodEnd), desc(payRuns._id));
  return {
    currency,
    items: rows.map(({ line, run }) => ({
      runId: run._id,
      lineId: line._id,
      number: run.number,
      kind: run.kind,
      title: run.title ?? null,
      periodStart: run.periodStart,
      periodEnd: run.periodEnd,
      payDay: run.payDay,
      status: run.status,
      lineStatus: line.status,
      gross: line.gross,
      deductions: line.deductions,
      net: line.net,
      paid: line.paid,
      payslipSentAt: line.payslipSentAt ? line.payslipSentAt.toISOString() : null,
    })),
  };
}

/** One of their payslips as a PDF (503 without Chrome, as every payslip). */
export async function myPayslipPdf(
  self: { userId: string; name: string; audit: AuditContext },
  lineId: string,
  options: { locale?: string | null },
): Promise<{ filename: string; pdf: Buffer }> {
  const employeeId = await myEmployeeId(self.userId);
  if (!isValidId(lineId)) throw new NotFoundError("Payslip");
  const [line] = await getDb()
    .select({ runId: payRunLines.payRunId })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(and(eq(payRunLines._id, lineId), eq(payRunLines.employeeId, employeeId), eq(payRunLines.active, true), inArray(payRuns.status, [...POSTED_RUN_STATUSES])))
    .limit(1);
  if (!line) throw new NotFoundError("Payslip");
  const run = await payRunRecordById(line.runId, (await accountingContext()).timezone);
  if (!run) throw new NotFoundError("Payslip");
  return payslipPdf(run, { lineId, locale: options.locale }, self);
}
