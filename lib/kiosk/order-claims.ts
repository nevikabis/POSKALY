import "server-only";

import crypto from "node:crypto";
import { and, eq, gt, or } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { audit, type AuditContext } from "@/lib/audit";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { kioskOrders } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { loadTillRegister } from "@/lib/pos/register-session";
import type { PosActor } from "@/lib/pos/pos-actor";
import { effectiveKioskOrderStatus, maySettleKioskOrder } from "./order-status";

export const KIOSK_CLAIM_LEASE_MS = 5 * 60_000;

export interface KioskClaimContext {
  registerId: string;
  cartSessionId: string;
}

export interface KioskClaimResult {
  token: string;
  expiresAt: string;
  orderId: string;
}

function kioskConflict(message: string, code: string): never {
  const error = new ConflictError(message);
  error.code = code;
  throw error;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function newToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

function validSession(value: string): string {
  const session = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(session)) throw new ValidationError("The kiosk cart session is malformed");
  return session;
}

/** Check the actual PIN-switched operator and narrow their rights for this register. */
export async function requireKioskTill(actor: PosActor, registerId: string): Promise<{ registerId: string; locationId: string }> {
  const till = await loadTillRegister(String(registerId ?? ""), actor.operator);
  // loadTillRegister calls assertOperatorAt, which refreshes a branch till role.
  if (!hasPermission(actor.operator.permissions, "pos.kiosk_orders")) {
    throw new AuthorizationError("You cannot manage kiosk orders at this register");
  }
  return { registerId: String(till.register._id), locationId: till.locationId };
}

async function lockedOrder(tx: Parameters<Parameters<typeof withTransaction>[1]>[0], orderId: string, locationId: string) {
  if (!isValidId(orderId)) throw new NotFoundError("Kiosk order");
  const [order] = await tx
    .select()
    .from(kioskOrders)
    .where(and(eq(kioskOrders._id, orderId), eq(kioskOrders.locationId, locationId)))
    .for("update")
    .limit(1);
  if (!order) throw new NotFoundError("Kiosk order");
  return order;
}

function assertSettleable(order: typeof kioskOrders.$inferSelect, now: Date): void {
  if (!maySettleKioskOrder({ storedStatus: order.status, expiresAt: order.expiresAt, payableUntil: order.payableUntil, now })) {
    kioskConflict("This kiosk order can no longer be settled", "KIOSK_ORDER_CUTOFF");
  }
}

/**
 * Atomically issue a new lease. A fresh token is deliberately returned for
 * every acquisition; only its hash is stored, so an old cart cannot renew or
 * settle after a release/takeover.
 */
export async function claimKioskOrder(input: {
  actor: PosActor;
  orderId: string;
  registerId: string;
  cartSessionId: string;
  takeover?: boolean;
  takeoverConfirmed?: boolean;
  now?: Date;
}): Promise<KioskClaimResult> {
  const { actor } = input;
  const till = await requireKioskTill(actor, input.registerId);
  const cartSessionId = validSession(input.cartSessionId);
  const now = input.now ?? new Date();
  const token = newToken();
  const expiresAt = new Date(now.getTime() + KIOSK_CLAIM_LEASE_MS);

  const claimed = await withTransaction("kiosk.claim", async (tx) => {
    const order = await lockedOrder(tx, input.orderId, till.locationId);
    assertSettleable(order, now);
    const claimedLive = Boolean(order.claimTokenHash && order.claimExpiresAt && order.claimExpiresAt.getTime() > now.getTime());
    if (claimedLive && (!input.takeover || input.takeoverConfirmed !== true)) {
      kioskConflict("This kiosk order is currently claimed at another till", "KIOSK_ORDER_TAKEN");
    }
    await tx
      .update(kioskOrders)
      .set({
        claimedBy: actor.operator.id,
        claimedRegisterId: till.registerId,
        claimedSessionId: cartSessionId,
        claimTokenHash: hashToken(token),
        claimedAt: now,
        claimExpiresAt: expiresAt,
      })
      .where(eq(kioskOrders._id, order._id));
    return { orderId: String(order._id), tookOver: claimedLive };
  });

  await audit(actor.audit, {
    action: claimed.tookOver ? "UPDATE" : "CREATE",
    resource: "sale",
    resourceId: claimed.orderId,
    resourceName: claimed.orderId,
    changes: { summary: claimed.tookOver ? "Kiosk order claim taken over" : "Kiosk order claimed" },
    metadata: { registerId: till.registerId, cartSessionId, takeover: claimed.tookOver },
  });
  return { orderId: claimed.orderId, token, expiresAt: expiresAt.toISOString() };
}

/** A live cart keeps its exact operator/register/session/token lease alive. */
export async function renewKioskClaim(input: {
  actor: PosActor;
  orderId: string;
  registerId: string;
  cartSessionId: string;
  claimToken: string;
  now?: Date;
}): Promise<{ expiresAt: string }> {
  const till = await requireKioskTill(input.actor, input.registerId);
  const cartSessionId = validSession(input.cartSessionId);
  const token = String(input.claimToken ?? "");
  if (token.length < 32) kioskConflict("The kiosk order claim is no longer valid", "KIOSK_CLAIM_LOST");
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + KIOSK_CLAIM_LEASE_MS);
  const updated = await getDb()
    .update(kioskOrders)
    .set({ claimExpiresAt: expiresAt })
    .where(
      and(
        eq(kioskOrders._id, input.orderId),
        eq(kioskOrders.locationId, till.locationId),
        eq(kioskOrders.claimedBy, input.actor.operator.id),
        eq(kioskOrders.claimedRegisterId, till.registerId),
        eq(kioskOrders.claimedSessionId, cartSessionId),
        eq(kioskOrders.claimTokenHash, hashToken(token)),
        gt(kioskOrders.claimExpiresAt, now),
        or(eq(kioskOrders.status, "placed"), eq(kioskOrders.status, "expired")),
      ),
    )
    .returning({ id: kioskOrders._id });
  if (updated.length !== 1) kioskConflict("The kiosk order claim is no longer valid", "KIOSK_CLAIM_LOST");
  return { expiresAt: expiresAt.toISOString() };
}

/** Release refuses stale carts rather than clearing a newer cashier's lease. */
export async function releaseKioskClaim(input: {
  actor: PosActor;
  orderId: string;
  registerId: string;
  cartSessionId: string;
  claimToken: string;
  now?: Date;
}): Promise<void> {
  const till = await requireKioskTill(input.actor, input.registerId);
  const cartSessionId = validSession(input.cartSessionId);
  const now = input.now ?? new Date();
  const released = await getDb()
    .update(kioskOrders)
    .set({ claimedBy: null, claimedRegisterId: null, claimedSessionId: null, claimTokenHash: null, claimedAt: null, claimExpiresAt: null })
    .where(
      and(
        eq(kioskOrders._id, input.orderId),
        eq(kioskOrders.locationId, till.locationId),
        eq(kioskOrders.claimedBy, input.actor.operator.id),
        eq(kioskOrders.claimedRegisterId, till.registerId),
        eq(kioskOrders.claimedSessionId, cartSessionId),
        eq(kioskOrders.claimTokenHash, hashToken(String(input.claimToken ?? ""))),
        gt(kioskOrders.claimExpiresAt, now),
      ),
    )
    .returning({ id: kioskOrders._id });
  if (released.length !== 1) kioskConflict("The kiosk order claim is no longer valid", "KIOSK_CLAIM_LOST");
}

/** Used by checkout inside its sale transaction: it never mutates a lease. */
export function kioskClaimMatches(order: typeof kioskOrders.$inferSelect, input: {
  operatorId: string;
  registerId: string;
  cartSessionId: string;
  claimToken: string;
  now?: Date;
}): boolean {
  const now = input.now ?? new Date();
  return order.claimedBy === input.operatorId
    && order.claimedRegisterId === input.registerId
    && order.claimedSessionId === input.cartSessionId
    && order.claimTokenHash === hashToken(input.claimToken)
    && Boolean(order.claimExpiresAt && order.claimExpiresAt.getTime() > now.getTime());
}

/** Staff metadata exposes only the status derived from a saved expiry, never mutates it on read. */
export function staffKioskOrderStatus(order: typeof kioskOrders.$inferSelect, now = new Date()) {
  return effectiveKioskOrderStatus(order.status, order.expiresAt, now);
}
