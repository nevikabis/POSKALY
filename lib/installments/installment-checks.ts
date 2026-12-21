import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { OPEN_CONTRACT_STATUSES, customers, installmentContracts, installmentScheduleLines, type InstallmentCheckJson } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { NotFoundError } from "@/lib/api/errors";
import { businessDay } from "@/lib/dates/business-time";
import { addPeriods, daysBetween, runChecks, sumMoney, type CheckFacts, type CheckPlan } from "./installment-rules";
import type { InstallmentClock } from "./installment-support";

/**
 * CG3 W3-T1 (IN9 step 3, IN10, IN16): the facts the checks are run on, read from the customer and their contracts. A flag
 * is never a stop: the application goes to an approver, the till asks a manager (`installments.approve`).
 */

function hasAddress(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return Object.values(value as Record<string, unknown>).some((part) => typeof part === "string" && part.trim().length > 0);
}

export async function checkFactsFor(
  customerId: string,
  input: { financed: number; idNumber?: string | null; address?: string | null; excludeContractId?: string | null },
  clock: InstallmentClock,
  executor: Executor = getDb(),
): Promise<CheckFacts> {
  const [customer] = await executor.select({ creditLimit: customers.creditLimit, balanceDue: customers.balanceDue, address: customers.address, taxId: customers.taxId }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const open = await executor
    .select({ id: installmentContracts._id, balance: installmentContracts.balance, financed: installmentContracts.financed, status: installmentContracts.status })
    .from(installmentContracts)
    .where(and(eq(installmentContracts.customerId, customerId), inArray(installmentContracts.status, [...OPEN_CONTRACT_STATUSES]), ...(input.excludeContractId ? [ne(installmentContracts._id, input.excludeContractId)] : [])));
  // A contract still waiting for its down payment owes its financed amount once it starts.
  const openBalance = sumMoney(open.map((row) => (row.status === "awaiting_deposit" ? row.financed : row.balance)), clock.currency);
  const since = addPeriods(clock.today, "daily", -365);
  const lines = await executor
    .select({ dueOn: installmentScheduleLines.dueOn, paidAt: installmentScheduleLines.paidAt, status: installmentScheduleLines.status })
    .from(installmentScheduleLines)
    .innerJoin(installmentContracts, eq(installmentContracts._id, installmentScheduleLines.contractId))
    .where(and(eq(installmentContracts.customerId, customerId), gte(installmentScheduleLines.dueOn, since), sql`${installmentScheduleLines.dueOn} < ${clock.today}`, ne(installmentScheduleLines.status, "superseded")));
  let worst = 0;
  for (const line of lines) {
    const settled = line.paidAt ? businessDay(line.paidAt, clock.timezone) : line.status === "open" || line.status === "part_paid" ? clock.today : null;
    if (settled) worst = Math.max(worst, daysBetween(line.dueOn, settled));
  }
  return {
    creditLimit: customer.creditLimit,
    owedOnAccount: customer.balanceDue,
    openInstallmentBalance: openBalance,
    financed: input.financed,
    openContracts: open.length,
    worstDaysLate: worst,
    hasIdNumber: Boolean(input.idNumber?.trim() || customer.taxId?.trim()),
    hasAddress: Boolean(input.address?.trim()) || hasAddress(customer.address),
  };
}

export async function runChecksFor(plan: CheckPlan, customerId: string, input: Parameters<typeof checkFactsFor>[1], clock: InstallmentClock, executor?: Executor): Promise<{ checks: InstallmentCheckJson[]; passed: boolean }> {
  const checks = runChecks(plan, await checkFactsFor(customerId, input, clock, executor), clock.currency);
  return { checks, passed: checks.every((check) => check.passed) };
}
