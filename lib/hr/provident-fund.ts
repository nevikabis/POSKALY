import "server-only";

import { and, eq, inArray, like, notLike, or } from "drizzle-orm";
import type { PayRunKind, PfLedgerKind } from "@/lib/hr/hr-values";
import { pfBalances, pfSettlement, pfVestedPercent, serviceSpan, settlesOnRun, type PfLedgerLike } from "@/lib/hr/pf-rules";
import { employeePfLedger, employees } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import type { HrSettings } from "@/lib/settings/sections/hr";

/**
 * The provident fund's ledger (docs/HRM2_PLAN.md §4.8, Q19): its one writer.
 * A balance is the sum of its signed lines (lib/hr/pf-rules.ts `pfBalances`).
 *
 * - **Approving a pay run** writes a line for each of its fund lines, keyed
 *   `pf:<pay run item>`: the member's share and the business's, a payout
 *   (negative) and a forfeit (the negative business line). For a fund held by
 *   a separate trust, a member whose last day falls in the run is settled in
 *   the ledger too (`pf:settle:<line>:payout|forfeit`): the trust pays them,
 *   posify records it.
 * - **Voiding it** writes the mirror of each of those lines (`<key>:void`).
 * - **Ending employment** (lib/hr/statutory.ts) records what a separate trust
 *   settles at once (`pf:end:<employee>:<n>:payout|forfeit`); hiring them
 *   again mirrors that.
 * - **Opening balances** (`pf:opening:<employee>:employee|employer`) record a
 *   fund that predates posify; importing again replaces them.
 *
 * The ledger is a record: the money is in the journals of the pay runs
 * (lib/accounting/payroll-postings.ts). Amounts never go to the activity log.
 */

export interface LedgerBy {
  userId: string;
  name: string;
}

/** A pay run as the ledgers read it. */
export interface StatutoryRun {
  _id: string;
  number: string;
  kind: PayRunKind;
  periodStart: string;
  periodEnd: string;
  lines: ReadonlyArray<{
    _id: string;
    employeeId: string;
    items: ReadonlyArray<{ _id: string; section: string; kind: string; amount: number; accountId: string | null }>;
  }>;
}

type PfRow = typeof employeePfLedger.$inferInsert;

/** Every ledger line of some members. */
export async function pfLedgerOf(executor: Executor, employeeIds: readonly string[]): Promise<Map<string, PfLedgerLike[]>> {
  const map = new Map<string, PfLedgerLike[]>(employeeIds.map((id) => [id, []]));
  if (employeeIds.length === 0) return map;
  const rows = await executor
    .select({ employeeId: employeePfLedger.employeeId, kind: employeePfLedger.kind, amount: employeePfLedger.amount, entryKey: employeePfLedger.entryKey })
    .from(employeePfLedger)
    .where(inArray(employeePfLedger.employeeId, [...employeeIds]));
  for (const row of rows) map.get(row.employeeId)?.push(row);
  return map;
}

const kindOfItem = (item: { kind: string; amount: number }): PfLedgerKind | null => {
  if (item.kind === "pf_employee") return "employee";
  if (item.kind === "pf_employer") return item.amount < 0 ? "forfeit" : "employer";
  if (item.kind === "pf_payout") return "payout";
  return null;
};

/** The fund lines of an approved run, in the approving transaction. */
export async function writePfLedgerForRun(tx: Tx, run: StatutoryRun, hr: HrSettings, by: LedgerBy, currency: string): Promise<void> {
  const rows: PfRow[] = [];
  const stamp = { day: run.periodEnd, note: `Pay run ${run.number}`, byUserId: by.userId, byName: by.name };
  for (const line of run.lines) {
    for (const item of line.items) {
      const kind = kindOfItem(item);
      if (!kind || item.amount === 0) continue;
      rows.push({ ...stamp, employeeId: line.employeeId, kind, amount: kind === "payout" ? -item.amount : item.amount, payRunItemId: item._id, entryKey: `pf:${item._id}` });
    }
  }

  // A separate trust settles a leaver: the ledger records it with their last run.
  if (hr.featureEnabled && hr.pf.enabled && hr.pf.heldBy === "fund" && run.kind === "regular" && run.lines.length > 0) {
    const people = await tx
      .select({ _id: employees._id, hireDate: employees.hireDate, endDate: employees.endDate })
      .from(employees)
      .where(inArray(employees._id, run.lines.map((line) => line.employeeId)));
    const leavers = people.filter((person) => settlesOnRun(person, { kind: run.kind, period: { to: run.periodEnd } }));
    const ledger = await pfLedgerOf(tx, leavers.map((person) => person._id));
    for (const person of leavers) {
      const line = run.lines.find((entry) => entry.employeeId === person._id)!;
      const balance = pfBalances([...(ledger.get(person._id) ?? []), ...rows.filter((row) => row.employeeId === person._id).map((row) => ({ kind: row.kind, amount: row.amount, entryKey: row.entryKey }))], currency);
      if (balance.total === 0) continue;
      const settled = pfSettlement(balance, pfVestedPercent(hr.pf.vesting, serviceSpan(person.hireDate, person.endDate!).totalYears), currency);
      if (settled.payout !== 0) rows.push({ ...stamp, employeeId: person._id, kind: "payout", amount: -settled.payout, entryKey: `pf:settle:${line._id}:payout`, note: `Paid out by the fund on leaving (pay run ${run.number})` });
      if (settled.forfeit !== 0) rows.push({ ...stamp, employeeId: person._id, kind: "forfeit", amount: -settled.forfeit, entryKey: `pf:settle:${line._id}:forfeit`, note: `Not vested on leaving (pay run ${run.number})` });
    }
  }
  if (rows.length) await tx.insert(employeePfLedger).values(rows).onConflictDoNothing({ target: employeePfLedger.entryKey });
}

/** The mirror of every ledger line a run wrote, in the voiding transaction. */
export async function reversePfLedgerForRun(tx: Tx, run: StatutoryRun, by: LedgerBy, reason: string): Promise<void> {
  const itemIds = run.lines.flatMap((line) => line.items.map((item) => item._id));
  const settleKeys = run.lines.flatMap((line) => [`pf:settle:${line._id}:payout`, `pf:settle:${line._id}:forfeit`]);
  if (itemIds.length === 0 && settleKeys.length === 0) return;
  const written = await tx
    .select()
    .from(employeePfLedger)
    .where(
      and(
        or(itemIds.length ? inArray(employeePfLedger.payRunItemId, itemIds) : undefined, inArray(employeePfLedger.entryKey, settleKeys)),
        notLike(employeePfLedger.entryKey, "%:void"),
      ),
    );
  await mirrorPfRows(tx, written, by, `Pay run ${run.number} voided: ${reason}`);
}

/** Writes the mirror of each line (`<key>:void`), once. */
export async function mirrorPfRows(tx: Tx, rows: ReadonlyArray<typeof employeePfLedger.$inferSelect>, by: LedgerBy, note: string): Promise<void> {
  if (rows.length === 0) return;
  await tx
    .insert(employeePfLedger)
    .values(
      rows.map((row) => ({
        employeeId: row.employeeId,
        day: row.day,
        kind: row.kind,
        amount: -row.amount,
        payRunItemId: row.payRunItemId,
        note: note.slice(0, 500),
        byUserId: by.userId,
        byName: by.name,
        entryKey: `${row.entryKey}:void`,
      })),
    )
    .onConflictDoNothing({ target: employeePfLedger.entryKey });
}

/** The lines recorded when someone's employment ended that are not mirrored yet (hiring them again undoes them). */
export async function openEndRows(tx: Tx, employeeId: string): Promise<Array<typeof employeePfLedger.$inferSelect>> {
  const rows = await tx
    .select()
    .from(employeePfLedger)
    .where(and(eq(employeePfLedger.employeeId, employeeId), like(employeePfLedger.entryKey, `pf:end:${employeeId}:%`)));
  const mirrored = new Set(rows.filter((row) => row.entryKey.endsWith(":void")).map((row) => row.entryKey.slice(0, -":void".length)));
  return rows.filter((row) => !row.entryKey.endsWith(":void") && !mirrored.has(row.entryKey));
}
