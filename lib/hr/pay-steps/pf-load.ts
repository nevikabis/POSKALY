import { and, eq, inArray } from "drizzle-orm";
import { pfBalances, pfMemberFrom } from "@/lib/hr/pf-rules";
import { employeeOneOffItems, employeePayItems, employeePfLedger, employees, hrVariablePayTypes, ledgerAccounts } from "@/lib/pg/schema";
import type { PfStepData } from "./pf";
import { nothingLoaded, type PayStepLoadContext, type PayStepLoaded } from "./types";

/**
 * What the provident fund step (./pf.ts) reads for a pay run, once, for
 * everyone on it: membership, the lines marked for the fund, each balance and
 * the account. Nothing while the fund is switched off. Kept apart from ./pf.ts
 * so the screens that import the calculation do not bundle the database.
 */
export async function loadPfStep(ctx: PayStepLoadContext): Promise<PayStepLoaded<PfStepData>> {
  if (!ctx.hr.featureEnabled || !ctx.hr.pf.enabled || ctx.employeeIds.length === 0) return nothingLoaded<PfStepData>();
  const ids = [...ctx.employeeIds];
  const [people, payItems, oneOffs, variableTypes, ledger, account] = await Promise.all([
    ctx.db
      .select({ _id: employees._id, hireDate: employees.hireDate, confirmedOn: employees.confirmedOn, pfMemberFrom: employees.pfMemberFrom })
      .from(employees)
      .where(inArray(employees._id, ids)),
    ctx.db
      .select({ employeeId: employeePayItems.employeeId, name: employeePayItems.name })
      .from(employeePayItems)
      .where(and(inArray(employeePayItems.employeeId, ids), eq(employeePayItems.section, "earning"), eq(employeePayItems.pfBase, true))),
    ctx.db
      .select({ employeeId: employeeOneOffItems.employeeId, _id: employeeOneOffItems._id })
      .from(employeeOneOffItems)
      .where(and(inArray(employeeOneOffItems.employeeId, ids), eq(employeeOneOffItems.status, "pending"), eq(employeeOneOffItems.pfBase, true))),
    ctx.db.select({ name: hrVariablePayTypes.name }).from(hrVariablePayTypes).where(and(eq(hrVariablePayTypes.section, "earning"), eq(hrVariablePayTypes.pfBase, true))),
    ctx.db
      .select({ employeeId: employeePfLedger.employeeId, kind: employeePfLedger.kind, amount: employeePfLedger.amount, entryKey: employeePfLedger.entryKey })
      .from(employeePfLedger)
      .where(inArray(employeePfLedger.employeeId, ids)),
    ctx.db.select({ _id: ledgerAccounts._id }).from(ledgerAccounts).where(eq(ledgerAccounts.systemKey, "provident_fund_payable")).limit(1),
  ]);
  const byPerson = <T extends { employeeId: string }>(rows: readonly T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows) map.set(row.employeeId, [...(map.get(row.employeeId) ?? []), row]);
    return map;
  };
  const itemsOf = byPerson(payItems);
  const oneOffsOf = byPerson(oneOffs);
  const ledgerOf = byPerson(ledger);
  const variableNames = variableTypes.map((type) => type.name);
  const loaded = new Map<string, PfStepData>();
  for (const person of people) {
    const balance = pfBalances(ledgerOf.get(person._id) ?? [], ctx.currency);
    loaded.set(person._id, {
      memberFrom: pfMemberFrom(person, ctx.hr.pf),
      markedOneOffIds: (oneOffsOf.get(person._id) ?? []).map((row) => row._id),
      markedNames: (itemsOf.get(person._id) ?? []).map((row) => row.name),
      markedVariableNames: variableNames,
      balance: { employee: balance.employee, employer: balance.employer },
      accountId: account[0]?._id ?? null,
    });
  }
  return loaded;
}
