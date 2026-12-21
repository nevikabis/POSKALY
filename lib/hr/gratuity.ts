import "server-only";

import { and, inArray, notLike } from "drizzle-orm";
import type { GratuityLedgerKind } from "@/lib/hr/hr-values";
import type { LedgerBy, StatutoryRun } from "@/lib/hr/provident-fund";
import { employeeGratuityLedger } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";

/**
 * The gratuity ledger (docs/HRM2_PLAN.md §4.9, Q20): its one writer. It holds
 * the provision: what the monthly runs provided (`provision`), what a payout
 * took out of it (`payout`, negative), what was released when someone left
 * short of it (`reverse`, negative) and an opening balance. Its sum is what
 * Gratuity provision holds for them.
 *
 * - Approving a pay run writes a line for each `gratuity_provision` line and
 *   each gratuity payout booked to the provision, keyed `gratuity:<item>`;
 *   a payout booked to the expense (no provision) is not in it.
 * - Voiding it writes the mirror of each (`<key>:void`).
 */

type GratuityRow = typeof employeeGratuityLedger.$inferInsert;

/** What the ledger holds for each of some people (their rows). */
export async function gratuityLedgerOf(executor: Executor, employeeIds: readonly string[]) {
  const map = new Map<string, Array<{ kind: GratuityLedgerKind; amount: number }>>(employeeIds.map((id) => [id, []]));
  if (employeeIds.length === 0) return map;
  const rows = await executor
    .select({ employeeId: employeeGratuityLedger.employeeId, kind: employeeGratuityLedger.kind, amount: employeeGratuityLedger.amount })
    .from(employeeGratuityLedger)
    .where(inArray(employeeGratuityLedger.employeeId, [...employeeIds]));
  for (const row of rows) map.get(row.employeeId)?.push(row);
  return map;
}

/** The gratuity lines of an approved run, in the approving transaction. */
export async function writeGratuityLedgerForRun(tx: Tx, run: StatutoryRun, provisionAccountId: string | null, by: LedgerBy): Promise<void> {
  const rows: GratuityRow[] = [];
  for (const line of run.lines) {
    for (const item of line.items) {
      if (item.amount === 0) continue;
      let kind: GratuityLedgerKind | null = null;
      if (item.kind === "gratuity_provision") kind = item.amount > 0 ? "provision" : "reverse";
      else if (item.kind === "gratuity" && provisionAccountId !== null && item.accountId === provisionAccountId) kind = "payout";
      if (!kind) continue;
      rows.push({
        employeeId: line.employeeId,
        day: run.periodEnd,
        kind,
        amount: kind === "payout" ? -item.amount : item.amount,
        payRunItemId: item._id,
        note: `Pay run ${run.number}`,
        byUserId: by.userId,
        byName: by.name,
        entryKey: `gratuity:${item._id}`,
      });
    }
  }
  if (rows.length) await tx.insert(employeeGratuityLedger).values(rows).onConflictDoNothing({ target: employeeGratuityLedger.entryKey });
}

/** The mirror of every gratuity line a run wrote, in the voiding transaction. */
export async function reverseGratuityLedgerForRun(tx: Tx, run: StatutoryRun, by: LedgerBy, reason: string): Promise<void> {
  const itemIds = run.lines.flatMap((line) => line.items.map((item) => item._id));
  if (itemIds.length === 0) return;
  const written = await tx
    .select()
    .from(employeeGratuityLedger)
    .where(and(inArray(employeeGratuityLedger.payRunItemId, itemIds), notLike(employeeGratuityLedger.entryKey, "%:void")));
  if (written.length === 0) return;
  await tx
    .insert(employeeGratuityLedger)
    .values(
      written.map((row) => ({
        employeeId: row.employeeId,
        day: row.day,
        kind: row.kind,
        amount: -row.amount,
        payRunItemId: row.payRunItemId,
        note: `Pay run ${run.number} voided: ${reason}`.slice(0, 500),
        byUserId: by.userId,
        byName: by.name,
        entryKey: `${row.entryKey}:void`,
      })),
    )
    .onConflictDoNothing({ target: employeeGratuityLedger.entryKey });
}
