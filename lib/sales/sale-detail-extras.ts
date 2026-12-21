import "server-only";

import type { SaleRecord } from "@/lib/sales/sale-record";

/**
 * What other modules add to a sale's detail (`saleDetail().extras`): L1's
 * points earned, spent and the customer's balance for the receipt. Each
 * extra is read-only and must not throw the detail away: a failure is
 * logged and the extra left out.
 *
 * Registered from a module imported by lib/sales/tender-modules.ts.
 */
export type SaleDetailExtra = (sale: SaleRecord) => Promise<unknown>;

const EXTRAS_KEY = "__posifySaleDetailExtras";

function extras(): Map<string, SaleDetailExtra> {
  const holder = globalThis as unknown as Record<string, Map<string, SaleDetailExtra> | undefined>;
  return (holder[EXTRAS_KEY] ??= new Map());
}

export function registerSaleDetailExtra(name: string, extra: SaleDetailExtra): void {
  extras().set(name, extra);
}

export async function collectSaleDetailExtras(sale: SaleRecord): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [name, extra] of extras()) {
    try {
      const value = await extra(sale);
      if (value !== undefined && value !== null) out[name] = value;
    } catch (error) {
      console.error(`[sales] detail extra ${name} failed on sale ${sale.number}:`, error);
    }
  }
  return out;
}
