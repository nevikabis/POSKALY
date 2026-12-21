import "server-only";

import {
  earnForPayment,
  earnForSale,
  loyaltyAtSale,
  loyaltyOnSale,
  readLoyaltySettings,
  reverseForReturn,
  reverseForVoid,
} from "@/lib/loyalty/loyalty";
import { registerSaleDetailExtra } from "@/lib/sales/sale-detail-extras";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import { eq } from "drizzle-orm";
import { idOrNull } from "@/lib/gift-cards/gift-card-store";
import { getDb } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema";
import { normalizeReceiptSettings } from "@/lib/settings/sections/receipt";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Loyalty points on the sale's lifecycle (T1's lib/sales/sale-hooks.ts), each
 * inside the sale's, the return's or the void's own transaction:
 * - a completed sale (POS or back office, online or replayed) earns on what
 *   was paid; a credit or deposit sale earns the rest as its due is paid;
 * - a return takes back its units' share of what the sale earned;
 * - a void takes back everything the sale earned (the `loyalty` tender's own
 *   reverse gives back the points it spent).
 *
 * Each writes through the event's `tx`; a hook with something to write
 * refuses an event without one (lib/gift-cards/gift-card-store.ts
 * `requireTx`).
 */
registerSaleHooks({
  name: "loyalty",
  onSale: {
    async inTransaction({ sale, operator, tx, now }) {
      // G10: dated when the sale was made — a replayed offline sale's soldAt, not when it synced
      // (an online sale's soldAt is `now`). Its points still follow today's rules: settings keep no history.
      await earnForSale(sale, { tx, actor: { id: operator.id, name: operator.name }, now: sale.soldAt ? new Date(sale.soldAt) : now });
    },
  },
  onReturn: {
    async inTransaction({ sale, saleReturn, operator, tx, now }) {
      await reverseForReturn(sale, saleReturn, { tx, actor: { id: operator.id, name: operator.name }, now });
    },
  },
  onVoid: {
    async inTransaction({ sale, operator, tx, now }) {
      await reverseForVoid(sale, { tx, actor: { id: operator.id, name: operator.name }, now });
    },
  },
  // A credit or deposit sale's due moved: its points follow the money (owner, 2026-10-19).
  onBalance: {
    async inTransaction({ sale, operator, tx, now, key }) {
      await earnForPayment(sale, { tx, key, now, actor: operator ? { id: operator.id, name: operator.name } : null });
    },
  },
});

/**
 * The receipt's points lines (`saleDetail().extras.loyalty`): earned and spent
 * on the sale, and the customer's balance. A reprint shows the sale as it was
 * rung up — what its own rows earned and spent, and the `balanceAfter` of the
 * last of them (G15; review V6: all three from the same rows). A sale whose
 * rows are from before that was kept, or that wrote none of its own (a credit
 * sale earns as it is paid), shows as it stands now: every row of it, and the
 * balance now.
 */
export interface SaleLoyaltyExtra {
  earned: number;
  redeemed: number;
  balance: number;
  /** Settings → Receipt `showLoyaltyBalance`. */
  showBalance: boolean;
}

registerSaleDetailExtra("loyalty", async (sale): Promise<SaleLoyaltyExtra | null> => {
  if (!sale.customerId) return null;
  const settings = await getSettingsLean();
  const [{ loyalty }, rows, atSale] = await Promise.all([readLoyaltySettings(settings), loyaltyOnSale(sale._id), loyaltyAtSale(sale)]);
  if (rows.length === 0 && !loyalty.enabled) return null;
  const showBalance = normalizeReceiptSettings(settings.receipt).showLoyaltyBalance;
  if (atSale) return { ...atSale, showBalance };
  const earned = rows.filter((row) => row.kind === "earn" || row.reverses === "earn").reduce((sum, row) => sum + row.points, 0);
  // `|| 0`: nothing spent is 0, not -0 (which prints as "-0").
  const redeemed = -rows.filter((row) => row.kind === "redeem" || row.reverses === "redeem").reduce((sum, row) => sum + row.points, 0) || 0;
  const customerId = idOrNull(sale.customerId);
  const [customer] = customerId
    ? await getDb().select({ points: customers.balanceLoyaltyPoints }).from(customers).where(eq(customers._id, customerId)).limit(1)
    : [];
  return { earned, redeemed, balance: Number(customer?.points ?? 0), showBalance };
});
