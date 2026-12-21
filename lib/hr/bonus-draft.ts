import "server-only";

import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { calculateBonusPay, bonusPeriodKey, type BonusLineInput } from "@/lib/hr/bonus-rules";
import type { PayRunWarning } from "@/lib/hr/hr-values";
import { defaultSalaryExpenseAccountId } from "@/lib/hr/pay-accounts";
import type { PayCalcAdvance, PayCalcManual, PayCalcResult } from "@/lib/hr/pay-calc";
import type { PayRunRecord } from "@/lib/hr/pay-run-records";
import { rateOn } from "@/lib/hr/pay-rules";
import * as pfStep from "@/lib/hr/pay-steps/pf";
import * as taxStep from "@/lib/hr/pay-steps/tax";
import type { PayStepLoadContext } from "@/lib/hr/pay-steps/types";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { employeeAdvances, employeePayRates, employees, hrBonusTemplates, hrDepartments } from "@/lib/pg/schema";
import type { HrSettings } from "@/lib/settings/sections/hr";

/**
 * A bonus run's draft worked out (docs/HRM2_PLAN.md §4.5, Q14, Q15), for
 * lib/hr/pay-runs.ts to write as it writes a monthly one.
 *
 * Who is on it and how much each gets is settled when the run is made (the
 * preview, lib/hr/bonus.ts) and kept on each line's `festival_bonus` line;
 * working it out again keeps those and the lines typed in, and works the
 * provident fund, income tax and (when the template says) advances out anew.
 * Nothing about hours, leave or commission is read, and the line's key is
 * `bonus:<run number>`, so the same month's monthly run takes nobody away.
 */

/** One person's bonus as the run is made with it, or as its draft keeps it. */
export interface BonusSeedLine extends BonusLineInput {
  employeeId: string;
}

/** The shape lib/hr/pay-runs.ts writes (its `DraftLine`). */
export interface BonusDraftLine {
  employeeId: string;
  periodKey: string;
  employeeName: string;
  employeeCode: string;
  jobTitle: string | null;
  departmentName: string | null;
  locationId: string;
  result: PayCalcResult;
}

/** Each person's bonus as a draft keeps it: their auto `festival_bonus` line. */
export function bonusSeedOf(run: Pick<PayRunRecord, "lines">): BonusSeedLine[] {
  return run.lines.flatMap((line) => {
    const item = line.items.find((entry) => entry.kind === "festival_bonus" && entry.source === "auto");
    return item ? [{ employeeId: line.employeeId, name: item.name, amount: item.amount, accountId: item.accountId ?? null }] : [];
  });
}

export async function workOutBonusDraft(
  run: Pick<PayRunRecord, "_id" | "kind" | "number" | "frequency" | "periodStart" | "periodEnd" | "locationId" | "bonusTemplateId" | "lines">,
  hr: HrSettings,
  currency: string,
  timezone: string,
  seed: readonly BonusSeedLine[] = bonusSeedOf(run),
): Promise<{ lines: BonusDraftLine[]; warnings: PayRunWarning[] }> {
  const db = getDb();
  const warnings: PayRunWarning[] = [];
  const ids = [...new Set(seed.map((entry) => entry.employeeId))];
  if (ids.length === 0) return { lines: [], warnings };
  const period = { from: run.periodStart, to: run.periodEnd };
  const [template] = run.bonusTemplateId
    ? await db.select({ recoverAdvances: hrBonusTemplates.recoverAdvances }).from(hrBonusTemplates).where(eq(hrBonusTemplates._id, run.bonusTemplateId)).limit(1)
    : [];
  const recoverAdvances = template?.recoverAdvances ?? false;
  const [people, rates, advances, defaultExpenseAccountId] = await Promise.all([
    db
      .select({
        _id: employees._id,
        code: employees.code,
        name: employees.name,
        jobTitle: employees.jobTitle,
        departmentName: hrDepartments.name,
        homeLocationId: employees.homeLocationId,
        hireDate: employees.hireDate,
        endDate: employees.endDate,
        workDays: employees.workDays,
        overtimeEligible: employees.overtimeEligible,
      })
      .from(employees)
      .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
      .where(inArray(employees._id, ids)),
    db.select().from(employeePayRates).where(inArray(employeePayRates.employeeId, ids)),
    recoverAdvances
      ? db
          .select()
          .from(employeeAdvances)
          .where(and(inArray(employeeAdvances.employeeId, ids), eq(employeeAdvances.status, "open"), ne(employeeAdvances.recovery, "manual")))
          .orderBy(asc(employeeAdvances.day), asc(employeeAdvances._id))
      : Promise.resolve([] as Array<typeof employeeAdvances.$inferSelect>),
    defaultSalaryExpenseAccountId({ hr }),
  ]);
  if (!defaultExpenseAccountId && seed.some((entry) => !entry.accountId)) warnings.push({ kind: "no_expense_account" });
  const personOf = new Map(people.map((person) => [person._id, person]));

  // The pay steps read for everyone on the run, once, knowing it is a bonus run.
  const stepContext: PayStepLoadContext = { db, run: { id: run._id, kind: "bonus", frequency: run.frequency, period, locationId: run.locationId }, hr, currency, timezone, employeeIds: ids };
  const [pfData, taxData] = await Promise.all([pfStep.load(stepContext), taxStep.load(stepContext)]);

  const manualOf = new Map<string, PayCalcManual[]>();
  for (const line of run.lines) {
    const manual = line.items
      .filter((item) => item.source === "manual")
      .map((item) => ({ section: item.section, kind: item.kind, name: item.name, amount: item.amount, quantity: item.quantity, rate: item.rate, accountId: item.accountId }));
    if (manual.length) manualOf.set(line.employeeId, manual);
  }

  const lines: BonusDraftLine[] = [];
  for (const entry of seed) {
    const person = personOf.get(entry.employeeId);
    if (!person) continue;
    const theirAdvances: PayCalcAdvance[] = advances
      .filter((advance) => advance.employeeId === person._id)
      .map((advance) => ({
        id: advance._id,
        number: advance.number,
        balance: quantizeToCurrency(advance.amount - advance.recovered - advance.writtenOff, currency),
        recovery: advance.recovery,
        perRunAmount: advance.perRunAmount ?? null,
      }));
    const result = calculateBonusPay({
      currency,
      period,
      settings: {
        prorateBy: hr.prorateBy,
        deductAbsence: hr.deductAbsence,
        overtimeOn: false,
        overtimeMultiplier: hr.overtime.multiplier,
        holidayMultiplier: hr.overtime.holidayMultiplier,
        weeklyHours: hr.weeklyHours,
      },
      employee: { id: person._id, hireDate: person.hireDate, endDate: person.endDate, workDays: person.workDays, overtimeEligible: person.overtimeEligible },
      rate: rateOn(
        rates.filter((rate) => rate.employeeId === person._id),
        run.periodEnd,
      ),
      bonus: { name: entry.name, amount: entry.amount, accountId: entry.accountId },
      manual: manualOf.get(person._id) ?? [],
      advances: theirAdvances,
      defaultExpenseAccountId,
      hr,
      steps: { pf: pfData.get(person._id), tax: taxData.get(person._id) },
    });
    lines.push({
      employeeId: person._id,
      periodKey: bonusPeriodKey(run.number),
      employeeName: person.name,
      employeeCode: person.code,
      jobTitle: person.jobTitle ?? null,
      departmentName: person.departmentName ?? null,
      locationId: person.homeLocationId,
      result,
    });
  }
  lines.sort((a, b) => a.employeeName.localeCompare(b.employeeName) || a.employeeCode.localeCompare(b.employeeCode));
  return { lines, warnings };
}
