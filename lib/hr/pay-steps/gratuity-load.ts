import { eq, inArray } from "drizzle-orm";
import { gratuityBalance } from "@/lib/hr/gratuity-rules";
import { employeeGratuityLedger, employeePayRates, ledgerAccounts } from "@/lib/pg/schema";
import type { GratuityStepData } from "./gratuity";
import { nothingLoaded, type PayStepLoadContext, type PayStepLoaded } from "./types";

/**
 * What the gratuity step (./gratuity.ts) reads for a pay run, once, for
 * everyone on it: their rates, what the ledger holds and the provision's
 * account. Nothing while gratuity is switched off or on a bonus run.
 */
export async function loadGratuityStep(ctx: PayStepLoadContext): Promise<PayStepLoaded<GratuityStepData>> {
  if (!ctx.hr.featureEnabled || !ctx.hr.gratuity.enabled || ctx.run.kind !== "regular" || ctx.employeeIds.length === 0) return nothingLoaded<GratuityStepData>();
  const ids = [...ctx.employeeIds];
  const [rates, ledger, account] = await Promise.all([
    ctx.db
      .select({ employeeId: employeePayRates.employeeId, effectiveFrom: employeePayRates.effectiveFrom, payType: employeePayRates.payType, amount: employeePayRates.amount })
      .from(employeePayRates)
      .where(inArray(employeePayRates.employeeId, ids)),
    ctx.db
      .select({ employeeId: employeeGratuityLedger.employeeId, kind: employeeGratuityLedger.kind, amount: employeeGratuityLedger.amount })
      .from(employeeGratuityLedger)
      .where(inArray(employeeGratuityLedger.employeeId, ids)),
    ctx.db.select({ _id: ledgerAccounts._id }).from(ledgerAccounts).where(eq(ledgerAccounts.systemKey, "gratuity_provision")).limit(1),
  ]);
  const loaded = new Map<string, GratuityStepData>();
  for (const id of ids) {
    loaded.set(id, {
      rates: rates.filter((rate) => rate.employeeId === id),
      provided: gratuityBalance(
        ledger.filter((row) => row.employeeId === id),
        ctx.currency,
      ),
      provisionAccountId: account[0]?._id ?? null,
    });
  }
  return loaded;
}
