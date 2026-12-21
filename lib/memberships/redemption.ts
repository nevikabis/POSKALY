import { and, eq, isNull } from "drizzle-orm";
import { customerPackages, packageRedemptions } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { giveBackRevenue, coveringItemIndex, useRevenue } from "./membership-rules";
import { packageAfterChange, recordHoldingEvent } from "./holding-store";

/**
 * CG3 W3-T6 (G13.1; D-526, F10): taking a use of a package, and giving it back. Both write inside the sale's, the
 * return's or the void's own transaction (`tx`), against the package row locked `for update`, so two tills cannot take the
 * same last visit.
 *
 * - **A use is once per sale line**, idempotent: the same line again answers the use it already made (the unique index
 *   `package_redemptions_use_line_key` backs it). It takes `uses` (the line's whole quantity) from the item the line covers, in
 *   the package named, and refuses a package that is not the customer's, not active, not started, past its end, or without
 *   enough left. Its revenue is `useRevenue` (price x uses / total uses, cut from the running total); the accounting job
 *   posts it after commit (`postUsageRecognition`, `recognised_at` set then).
 * - **A give-back** (a return of the line, or a void of the sale) undoes the use once: the item's `used` falls, a used-up
 *   package is active again, and the revenue it recognised is taken back by its own row.
 */

export interface RedemptionActor {
  id: string | null;
  name: string | null;
}

export interface UseInput {
  tx: Tx;
  packageId: string;
  /** The sale's customer: the package must be theirs. */
  customerId: string | null;
  productId: string;
  variantId: string | null;
  uses: number;
  saleId: string;
  saleLineId: string;
  saleNumber: string;
  appointmentId?: string | null;
  actor: RedemptionActor;
  today: string;
  currency: string;
}

export interface UseResult {
  redemptionId: string;
  packageId: string;
  leftAfter: number;
  value: number;
  /** False when the line had used it already (a retry). */
  created: boolean;
}

export async function usePackageForLine(input: UseInput): Promise<UseResult> {
  const { tx } = input;
  const [held] = await tx.select().from(customerPackages).where(eq(customerPackages._id, input.packageId)).limit(1).for("update");
  if (!held) throw new NotFoundError("Package");
  const [done] = await tx.select().from(packageRedemptions).where(and(eq(packageRedemptions.saleLineId, input.saleLineId), eq(packageRedemptions.kind, "use"))).limit(1);
  if (done) return { redemptionId: done._id, packageId: done.packageId, leftAfter: done.leftAfter, value: done.value, created: false };
  if (!input.customerId || held.customerId !== input.customerId) throw new ValidationError({ package: ["That package belongs to another customer"] });
  if (!Number.isInteger(input.uses) || input.uses < 1) throw new ValidationError({ package: ["A package covers whole visits"] });
  const index = coveringItemIndex({ id: held._id, status: held.status, startsOn: held.startsOn, endsOn: held.endsOn ?? null, items: held.items }, { productId: input.productId, variantId: input.variantId }, input.uses, input.today);
  if (index < 0) {
    throw new ConflictError("That package does not cover this item, has none left, or has ended", { membershipRefusal: "not_covered" });
  }
  // eslint-disable-next-line react-hooks/rules-of-hooks -- a server function named use*, not a React hook
  const value = useRevenue(held.value, held.totalUses, held.usedUses, input.uses, input.currency);
  const next = packageAfterChange(held, index, input.uses, input.today);
  await tx.update(customerPackages).set({ items: next.items, usedUses: next.usedUses, status: next.status, updatedAt: new Date() }).where(eq(customerPackages._id, held._id));
  const [row] = await tx
    .insert(packageRedemptions)
    .values({
      packageId: held._id,
      customerId: held.customerId,
      kind: "use",
      productId: input.productId,
      variantId: held.items[index]!.variantId,
      uses: input.uses,
      saleId: input.saleId,
      saleLineId: input.saleLineId,
      saleNumber: input.saleNumber,
      appointmentId: input.appointmentId ?? null,
      value,
      usedAfter: next.usedUses,
      leftAfter: held.totalUses - next.usedUses,
      byUserId: input.actor.id,
      byName: input.actor.name,
    })
    .returning({ id: packageRedemptions._id });
  await recordHoldingEvent(tx, {
    holdingKind: "package",
    holdingId: held._id,
    customerId: held.customerId,
    kind: "used",
    summary: `Used ${input.uses} x ${held.items[index]!.name} · ${input.saleNumber}`,
    actor: input.actor,
  });
  return { redemptionId: row!.id, packageId: held._id, leftAfter: held.totalUses - next.usedUses, value, created: true };
}

export interface GiveBackInput {
  tx: Tx;
  saleLineId: string;
  /** Units of the line given back (a partial return gives back that many; at most the use). */
  qty: number;
  actor: RedemptionActor;
  today: string;
  currency: string;
}

/** Gives back the use a sale line made, once. Nothing happens for a line that used no package, or whose use was given back. */
export async function giveBackForLine(input: GiveBackInput): Promise<{ redemptionId: string; leftAfter: number } | null> {
  const { tx } = input;
  const [use] = await tx.select().from(packageRedemptions).where(and(eq(packageRedemptions.saleLineId, input.saleLineId), eq(packageRedemptions.kind, "use"))).limit(1);
  if (!use) return null;
  const [back] = await tx.select({ id: packageRedemptions._id }).from(packageRedemptions).where(and(eq(packageRedemptions.reversesId, use._id), eq(packageRedemptions.kind, "give_back"))).limit(1);
  if (back) return null;
  const [held] = await tx.select().from(customerPackages).where(eq(customerPackages._id, use.packageId)).limit(1).for("update");
  if (!held) return null;
  const uses = Math.max(1, Math.min(use.uses, Math.floor(input.qty)));
  const index = held.items.findIndex((item) => item.productId === use.productId && (item.variantId ?? "") === (use.variantId ?? ""));
  const value = giveBackRevenue(held.value, held.totalUses, held.usedUses, uses, input.currency);
  const next = packageAfterChange(held, index < 0 ? 0 : index, -uses, input.today);
  await tx.update(customerPackages).set({ items: next.items, usedUses: next.usedUses, status: next.status, updatedAt: new Date() }).where(eq(customerPackages._id, held._id));
  const [row] = await tx
    .insert(packageRedemptions)
    .values({
      packageId: held._id,
      customerId: held.customerId,
      kind: "give_back",
      productId: use.productId,
      variantId: use.variantId,
      uses,
      saleId: use.saleId,
      saleLineId: null,
      saleNumber: use.saleNumber,
      reversesId: use._id,
      // A use not yet on the books has nothing to take back: it is marked posted with its own row.
      value: use.recognisedAt ? value : 0,
      usedAfter: next.usedUses,
      leftAfter: held.totalUses - next.usedUses,
      recognisedAt: use.recognisedAt ? null : new Date(),
      byUserId: input.actor.id,
      byName: input.actor.name,
    })
    .returning({ id: packageRedemptions._id });
  if (!use.recognisedAt) {
    // Its revenue was never posted: cancel the use's own row so the drain does not post it after the give-back.
    await tx.update(packageRedemptions).set({ recognisedAt: new Date() }).where(and(eq(packageRedemptions._id, use._id), isNull(packageRedemptions.recognisedAt)));
  }
  await recordHoldingEvent(tx, {
    holdingKind: "package",
    holdingId: held._id,
    customerId: held.customerId,
    kind: "given_back",
    summary: `Given back ${uses} x ${held.items[index < 0 ? 0 : index]?.name ?? "item"}`,
    actor: input.actor,
  });
  return { redemptionId: row!.id, leftAfter: held.totalUses - next.usedUses };
}
