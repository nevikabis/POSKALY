import "server-only";

import { asc, eq, inArray } from "drizzle-orm";
import { businessDay, dayEnd } from "@/lib/dates/business-time";
import type { AdvanceRecoveryMode, AdvanceRecoverySource, AdvanceStatus } from "@/lib/hr/hr-values";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeAdvanceRecoveries, employeeAdvances, employees } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import type { AdvanceRecoveryLike, EmployeeAdvanceLike } from "@/lib/accounting/payroll-postings";

/**
 * Advances as read from the database (docs/HRM_PLAN.md §4.8), with their
 * recoveries and the employee's name: what lib/hr/advances.ts shows and what
 * the `employee_advance` accounting event posts from. Apart from advances.ts so
 * the event (lib/accounting/post-events.ts) reads them without importing the
 * service that calls it.
 */

export interface AdvanceRecoveryRecord extends AdvanceRecoveryLike {
  _id: string;
  source: AdvanceRecoverySource;
  day: string;
  payRunItemId: string | null;
  accountId: string | null;
  accountLocationId: string | null;
  status: "posted" | "reversed";
  reversedAt: Date | null;
  reversedByName: string | null;
  reversalReason: string | null;
  requestKey: string | null;
  byName: string | null;
  createdAt: Date;
}

export interface EmployeeAdvanceRecord extends EmployeeAdvanceLike {
  _id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  employeeHomeLocationId: string;
  day: string;
  paidAccountId: string;
  accountLocationId: string | null;
  recovery: AdvanceRecoveryMode;
  perRunAmount: number | null;
  recovered: number;
  writtenOff: number;
  repaymentSeq: number;
  status: AdvanceStatus;
  reversedAt: Date | null;
  reversedByName: string | null;
  reversalReason: string | null;
  requestKey: string | null;
  byName: string | null;
  createdAt: Date;
  updatedAt: Date;
  recoveries: AdvanceRecoveryRecord[];
}

/**
 * When something dated on a business day happened: the moment it was
 * recorded when that was the same day, else the end of that day (as
 * `documentInstant` dates a document entered for a past day).
 */
export function instantOfDay(day: string, recordedAt: Date, timezone: string): Date {
  return businessDay(recordedAt, timezone) === day ? new Date(recordedAt) : dayEnd(day, timezone);
}

type AdvanceRow = typeof employeeAdvances.$inferSelect;

/** The advances of the given rows, each with its recoveries (oldest first) and its employee. */
export async function advanceRecordsOf(rows: AdvanceRow[], timezone: string, executor: Executor = getDb()): Promise<EmployeeAdvanceRecord[]> {
  if (rows.length === 0) return [];
  const [recoveries, people] = await Promise.all([
    executor
      .select()
      .from(employeeAdvanceRecoveries)
      .where(inArray(employeeAdvanceRecoveries.advanceId, rows.map((row) => row._id)))
      .orderBy(asc(employeeAdvanceRecoveries.advanceId), asc(employeeAdvanceRecoveries.seq)),
    executor
      .select({ _id: employees._id, code: employees.code, name: employees.name, homeLocationId: employees.homeLocationId })
      .from(employees)
      .where(inArray(employees._id, [...new Set(rows.map((row) => row.employeeId))])),
  ]);
  const byAdvance = new Map<string, AdvanceRecoveryRecord[]>();
  for (const row of recoveries) {
    const record: AdvanceRecoveryRecord = {
      _id: row._id,
      seq: row.seq,
      source: row.source,
      amount: row.amount,
      day: row.day,
      at: instantOfDay(row.day, row.createdAt, timezone),
      payRunItemId: row.payRunItemId ?? null,
      accountId: row.accountId ?? null,
      accountLocationId: row.accountLocationId ?? null,
      status: row.status,
      reversedAt: row.reversedAt ?? null,
      reversedByName: row.reversedByName ?? null,
      reversalReason: row.reversalReason ?? null,
      requestKey: row.requestKey ?? null,
      byName: row.byName ?? null,
      createdAt: row.createdAt,
    };
    byAdvance.set(row.advanceId, [...(byAdvance.get(row.advanceId) ?? []), record]);
  }
  const personOf = new Map(people.map((person) => [person._id, person]));
  return rows.map((row) => {
    const person = personOf.get(row.employeeId);
    return {
      _id: row._id,
      number: row.number,
      employeeId: row.employeeId,
      employeeCode: person?.code ?? "",
      employeeName: person?.name ?? "",
      employeeHomeLocationId: person?.homeLocationId ?? "",
      day: row.day,
      givenAt: instantOfDay(row.day, row.createdAt, timezone),
      amount: row.amount,
      paidAccountId: row.paidAccountId,
      accountLocationId: row.accountLocationId ?? null,
      recovery: row.recovery,
      perRunAmount: row.perRunAmount ?? null,
      recovered: row.recovered,
      writtenOff: row.writtenOff,
      repaymentSeq: row.repaymentSeq,
      status: row.status,
      note: row.note ?? null,
      reversedAt: row.reversedAt ?? null,
      reversedByName: row.reversedByName ?? null,
      reversalReason: row.reversalReason ?? null,
      requestKey: row.requestKey ?? null,
      byName: row.byName ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      recoveries: byAdvance.get(row._id) ?? [],
    };
  });
}

/** One advance with its recoveries, or null. */
export async function advanceRecordById(id: string, timezone: string, executor: Executor = getDb()): Promise<EmployeeAdvanceRecord | null> {
  if (!isValidId(id)) return null;
  const rows = await executor.select().from(employeeAdvances).where(eq(employeeAdvances._id, id)).limit(1);
  return (await advanceRecordsOf(rows, timezone, executor))[0] ?? null;
}
