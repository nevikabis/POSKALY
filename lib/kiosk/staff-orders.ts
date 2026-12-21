import "server-only";

import { and, desc, eq, gt, ilike, inArray, or } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { kioskOrderLines, kioskOrders, kiosks, locations, registers, users } from "@/lib/pg/schema";
import type { PosActor } from "@/lib/pos/pos-actor";
import { withTransaction } from "@/lib/pg/transaction";
import { effectiveKioskOrderStatus, maySettleKioskOrder } from "./order-status";
import { requireKioskTill } from "./order-claims";
import type { KioskOrderStatus } from "./contracts";

const STAFF_ORDER_STATUSES: readonly KioskOrderStatus[] = ["placed", "paid", "ready", "handed_over", "cancelled", "expired"];

export interface StaffKioskOrderSummary {
  id: string;
  number: string;
  ticket: string;
  businessDate: string;
  status: KioskOrderStatus;
  customerName: string | null;
  currency: string;
  estimatedTotal: number;
  placedAt: string;
  expiresAt: string;
  payableUntil: string;
  handoverMode: "at_payment" | "separate";
  branchName: string;
  kioskName: string;
  claimedBy: { id: string; name: string; registerId: string; registerName: string; expiresAt: string } | null;
}

export interface StaffKioskOrderDetail extends StaffKioskOrderSummary {
  lines: Array<{
    productId: string;
    variantId: string | null;
    name: string;
    variantLabel: string | null;
    qty: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  saleId: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

type JoinedOrder = typeof kioskOrders.$inferSelect & {
  kioskName: string;
  branchName: string;
  claimedByName: string | null;
  claimedRegisterName: string | null;
};

function visibleStatus(order: typeof kioskOrders.$inferSelect, now: Date) {
  return effectiveKioskOrderStatus(order.status, order.expiresAt, now);
}

function summaryOf(order: JoinedOrder, now: Date): StaffKioskOrderSummary {
  const claimedLive = Boolean(order.claimTokenHash && order.claimExpiresAt && order.claimExpiresAt.getTime() > now.getTime() && order.claimedBy && order.claimedRegisterId);
  return {
    id: String(order._id),
    number: order.number,
    ticket: order.ticket,
    businessDate: order.businessDate,
    status: visibleStatus(order, now),
    customerName: order.customerName ?? null,
    currency: order.currency,
    estimatedTotal: order.estimatedTotal,
    placedAt: order.placedAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    payableUntil: order.payableUntil.toISOString(),
    handoverMode: order.handoverMode,
    branchName: order.branchName,
    kioskName: order.kioskName,
    claimedBy: claimedLive
      ? {
          id: String(order.claimedBy),
          name: order.claimedByName ?? "Unknown cashier",
          registerId: String(order.claimedRegisterId),
          registerName: order.claimedRegisterName ?? "Unknown register",
          expiresAt: order.claimExpiresAt!.toISOString(),
        }
      : null,
  };
}

async function orderForStaff(locationId: string, orderId: string): Promise<JoinedOrder> {
  if (!isValidId(orderId)) throw new NotFoundError("Kiosk order");
  const rows = await getDb()
    .select({
      order: kioskOrders,
      kioskName: kiosks.name,
      branchName: locations.name,
      claimedByName: users.name,
      claimedRegisterName: registers.name,
    })
    .from(kioskOrders)
    .innerJoin(kiosks, eq(kiosks._id, kioskOrders.kioskId))
    .innerJoin(locations, eq(locations._id, kioskOrders.locationId))
    .leftJoin(users, eq(users.id, kioskOrders.claimedBy))
    .leftJoin(registers, eq(registers._id, kioskOrders.claimedRegisterId))
    .where(and(eq(kioskOrders._id, orderId), eq(kioskOrders.locationId, locationId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new NotFoundError("Kiosk order");
  return { ...row.order, kioskName: row.kioskName, branchName: row.branchName, claimedByName: row.claimedByName, claimedRegisterName: row.claimedRegisterName };
}

/** Queue/search is always scoped to an actual register, not just a signed-in account. */
export async function listStaffKioskOrders(input: {
  actor: PosActor;
  registerId: string;
  search?: string | null;
  businessDate?: string | null;
  statuses?: string[] | null;
  now?: Date;
}): Promise<StaffKioskOrderSummary[]> {
  const till = await requireKioskTill(input.actor, input.registerId);
  const now = input.now ?? new Date();
  const search = String(input.search ?? "").trim().slice(0, 64);
  const businessDate = /^\d{4}-\d{2}-\d{2}$/.test(String(input.businessDate ?? "")) ? String(input.businessDate) : null;
  const statuses = new Set<KioskOrderStatus>((input.statuses ?? []).filter((status): status is KioskOrderStatus => STAFF_ORDER_STATUSES.includes(status as KioskOrderStatus)));
  const conditions = [eq(kioskOrders.locationId, till.locationId)];
  if (search) {
    conditions.push(or(ilike(kioskOrders.ticket, `%${search}%`), ilike(kioskOrders.number, `%${search}%`))!);
  }
  if (businessDate) conditions.push(eq(kioskOrders.businessDate, businessDate));
  if (statuses.size > 0 && !statuses.has("expired")) conditions.push(inArray(kioskOrders.status, [...statuses]));
  const rows = await getDb()
    .select({ order: kioskOrders, kioskName: kiosks.name, branchName: locations.name, claimedByName: users.name, claimedRegisterName: registers.name })
    .from(kioskOrders)
    .innerJoin(kiosks, eq(kiosks._id, kioskOrders.kioskId))
    .innerJoin(locations, eq(locations._id, kioskOrders.locationId))
    .leftJoin(users, eq(users.id, kioskOrders.claimedBy))
    .leftJoin(registers, eq(registers._id, kioskOrders.claimedRegisterId))
    .where(and(...conditions))
    .orderBy(desc(kioskOrders.placedAt))
    .limit(200);
  return rows
    .map((row) => summaryOf({ ...row.order, kioskName: row.kioskName, branchName: row.branchName, claimedByName: row.claimedByName, claimedRegisterName: row.claimedRegisterName }, now))
    .filter((order) => statuses.size === 0 || statuses.has(order.status));
}

export async function getStaffKioskOrder(input: { actor: PosActor; registerId: string; orderId: string; now?: Date }): Promise<StaffKioskOrderDetail> {
  const till = await requireKioskTill(input.actor, input.registerId);
  const now = input.now ?? new Date();
  const order = await orderForStaff(till.locationId, input.orderId);
  const lines = await getDb().select().from(kioskOrderLines).where(eq(kioskOrderLines.orderId, order._id)).orderBy(kioskOrderLines.position);
  return {
    ...summaryOf(order, now),
    lines: lines.map((line) => ({
      productId: String(line.productId),
      variantId: line.variantId ? String(line.variantId) : null,
      name: line.name,
      variantLabel: line.variantLabel,
      qty: line.qty,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
    })),
    saleId: order.saleId ? String(order.saleId) : null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    cancelReason: order.cancelReason ?? null,
  };
}

/** Cancellation uses the same live lease check as checkout to protect a newer cashier. */
export async function cancelStaffKioskOrder(input: {
  actor: PosActor;
  registerId: string;
  orderId: string;
  cartSessionId: string;
  claimToken: string;
  reason: string;
  now?: Date;
}): Promise<void> {
  const till = await requireKioskTill(input.actor, input.registerId);
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError("Say why the kiosk order is cancelled");
  const cartSessionId = String(input.cartSessionId ?? "").trim();
  const now = input.now ?? new Date();
  const crypto = await import("node:crypto");
  const tokenHash = crypto.createHash("sha256").update(String(input.claimToken ?? "")).digest("hex");
  await withTransaction("kiosk.cancel", async (tx) => {
    if (!isValidId(input.orderId)) throw new NotFoundError("Kiosk order");
    const [order] = await tx
      .select()
      .from(kioskOrders)
      .where(and(eq(kioskOrders._id, input.orderId), eq(kioskOrders.locationId, till.locationId)))
      .for("update")
      .limit(1);
    if (!order) throw new NotFoundError("Kiosk order");
    if (!maySettleKioskOrder({ storedStatus: order.status, expiresAt: order.expiresAt, payableUntil: order.payableUntil, now })) {
      throw new ConflictError("This kiosk order can no longer be cancelled");
    }
    const changed = await tx
      .update(kioskOrders)
      .set({
        status: "cancelled",
        cancelledAt: now,
        cancelledBy: input.actor.operator.id,
        cancelReason: reason,
        claimedBy: null,
        claimedRegisterId: null,
        claimedSessionId: null,
        claimTokenHash: null,
        claimedAt: null,
        claimExpiresAt: null,
      })
      .where(and(
        eq(kioskOrders._id, order._id),
        eq(kioskOrders.claimedBy, input.actor.operator.id),
        eq(kioskOrders.claimedRegisterId, till.registerId),
        eq(kioskOrders.claimedSessionId, cartSessionId),
        eq(kioskOrders.claimTokenHash, tokenHash),
        gt(kioskOrders.claimExpiresAt, now),
      ))
      .returning({ id: kioskOrders._id });
    if (changed.length !== 1) {
      const error = new ConflictError("The kiosk order claim is no longer valid");
      error.code = "KIOSK_CLAIM_LOST";
      throw error;
    }
  });
  await audit(input.actor.audit, {
    action: "UPDATE",
    resource: "sale",
    resourceId: input.orderId,
    resourceName: input.orderId,
    changes: { summary: "Kiosk order cancelled" },
    metadata: { reason, registerId: till.registerId },
  });
}
