import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, tradeFloorPolicies, TRADE_FLOOR_POLICIES, type TradeFloorPolicy } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { tradeTypeLabel, tradeTypesOn, TRADE_TYPES_OFF_MESSAGE } from "@/lib/customers/trade-types";
import { isValidId, newId } from "@/lib/ids";

/**
 * BT Wave 2 Lane HP2 (D-750; 08-hardware.md "Contractor, Builder, Engineer", 10-auto-parts.md "Garage/Fleet/Taxi/Insurance
 * এবং price floor"): what a customer's trade type does to the price floor (D-774). Hardware and auto parts both read it;
 * kept here, beside the other trade wiring of this lane.
 *
 *   ask    (no row says the same) a line under its floor needs `pos.below_floor`, or a colleague's approval at the till.
 *   allow  the trade's customers are sold under the floor without asking (an insurance claim or a fleet contract priced
 *          elsewhere); the sale or document is still audited with the trade named.
 *
 * The price list of a trade stays D-774's `trade_type_terms`; `trade-pricing.ts` hands it to the price resolver.
 */

const KEY = /^[a-z][a-z0-9_]{0,39}$/;

export interface TradeFloorPolicyView {
  tradeType: string;
  label: string;
  policy: TradeFloorPolicy;
  note: string | null;
  updatedAt: string | null;
}

export async function listTradeFloorPolicies(): Promise<{ policies: TradeFloorPolicyView[] }> {
  const rows = await db.select().from(tradeFloorPolicies).orderBy(asc(tradeFloorPolicies.tradeType));
  return {
    policies: rows.map((row) => ({ tradeType: row.tradeType, label: tradeTypeLabel(row.tradeType), policy: row.policy, note: row.note ?? null, updatedAt: row.updatedAt.toISOString() })),
  };
}

/** Sets a trade's floor policy (`ask` or `allow`); audited. Refused while trade types are off. */
export async function saveTradeFloorPolicy(
  tradeType: string,
  input: { policy: TradeFloorPolicy; note?: string | null },
  actor: { userId: string | null; audit: AuditContext },
): Promise<TradeFloorPolicyView> {
  if (!(await tradeTypesOn())) throw new ValidationError(TRADE_TYPES_OFF_MESSAGE);
  const key = String(tradeType ?? "").trim().toLowerCase();
  const errors: Record<string, string[]> = {};
  if (!KEY.test(key)) (errors.tradeType ??= []).push("Small letters, digits and _, starting with a letter, at most 40");
  if (!TRADE_FLOOR_POLICIES.includes(input.policy)) (errors.policy ??= []).push(`One of ${TRADE_FLOOR_POLICIES.join(", ")}`);
  const note = typeof input.note === "string" ? input.note.trim() || null : null;
  if (note && note.length > 200) (errors.note ??= []).push("At most 200 characters");
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const now = new Date();
  const [before] = await db.select({ policy: tradeFloorPolicies.policy }).from(tradeFloorPolicies).where(eq(tradeFloorPolicies.tradeType, key)).limit(1);
  const [row] = await db
    .insert(tradeFloorPolicies)
    .values({ _id: newId(), tradeType: key, policy: input.policy, note, setBy: actor.userId, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: [tradeFloorPolicies.tradeType], set: { policy: input.policy, note, setBy: actor.userId, updatedAt: now } })
    .returning();
  await audit(actor.audit, {
    action: "SETTINGS_CHANGE",
    resource: "customer",
    resourceName: tradeTypeLabel(key),
    changes: {
      before: { policy: before?.policy ?? "ask" },
      after: { policy: input.policy },
      fields: ["policy"],
      summary: input.policy === "allow" ? `${tradeTypeLabel(key)} customers may be sold below the minimum price` : `${tradeTypeLabel(key)} customers need an approval below the minimum price`,
    },
  });
  return { tradeType: key, label: tradeTypeLabel(key), policy: row!.policy, note: row!.note ?? null, updatedAt: row!.updatedAt.toISOString() };
}

export interface CustomerFloorPolicy {
  tradeType: string | null;
  policy: TradeFloorPolicy;
}

/**
 * A customer's floor policy: their trade's, `ask` when they have none, the trade has no row, or trade types are off (a
 * switched-off feature never lets a sale under the floor). Read by price-floors.ts before it asks for an approval.
 */
export async function floorPolicyOfCustomer(customerId: string | null | undefined, executor: Executor = db): Promise<CustomerFloorPolicy> {
  if (!customerId || !isValidId(customerId)) return { tradeType: null, policy: "ask" };
  const [row] = await executor
    .select({ tradeType: customers.tradeType, policy: tradeFloorPolicies.policy })
    .from(customers)
    .leftJoin(tradeFloorPolicies, eq(tradeFloorPolicies.tradeType, customers.tradeType))
    .where(eq(customers._id, customerId.toLowerCase()))
    .limit(1);
  if (!row?.tradeType) return { tradeType: null, policy: "ask" };
  if (row.policy !== "allow") return { tradeType: row.tradeType, policy: "ask" };
  return (await tradeTypesOn()) ? { tradeType: row.tradeType, policy: "allow" } : { tradeType: row.tradeType, policy: "ask" };
}

/** Whether a customer's trade lets a line go under its floor without asking (`allow`). */
export async function tradeAllowsBelowFloor(customerId: string | null | undefined, executor: Executor = db): Promise<{ allowed: boolean; tradeType: string | null }> {
  const found = await floorPolicyOfCustomer(customerId, executor);
  return { allowed: found.policy === "allow", tradeType: found.tradeType };
}

export async function readTradeFloorPolicy(tradeType: string): Promise<TradeFloorPolicyView> {
  const key = String(tradeType ?? "").trim().toLowerCase();
  if (!KEY.test(key)) throw new NotFoundError("Trade type not found");
  const [row] = await db.select().from(tradeFloorPolicies).where(eq(tradeFloorPolicies.tradeType, key)).limit(1);
  return { tradeType: key, label: tradeTypeLabel(key), policy: row?.policy ?? "ask", note: row?.note ?? null, updatedAt: row ? row.updatedAt.toISOString() : null };
}
