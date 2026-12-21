import "server-only";

import { createHash } from "node:crypto";
import { and, count, eq, gt } from "drizzle-orm";
import { ConflictError, NotFoundError, RateLimitError } from "@/lib/api/errors";
import { checkRateLimit } from "@/lib/rate-limit";
import { newId } from "@/lib/ids";
import { nextDocumentNumber } from "@/lib/numbering";
import { getDb } from "@/lib/pg/client";
import { kioskOrderLines, kioskOrders, kiosks } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { withTransaction } from "@/lib/pg/transaction";
import { quoteSaleTotal } from "@/lib/sales/sale-quote";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { requireKioskNewIntake } from "./kiosk-auth";
import { canonicalKioskLines, resolveKioskLines } from "./catalog";
import { effectiveKioskOrderStatus, kioskOrderCutoffs } from "./order-status";
import { nextKioskTicket } from "./ticket-number";
import type { KioskDeviceDto, KioskOrderSummaryDto, KioskPlaceOrderInput, KioskQuoteDto, KioskQuoteLineInput } from "./contracts";

type OrderRow = typeof kioskOrders.$inferSelect;

function conflict(message: string, code: string): never {
  const error = new ConflictError(message);
  error.code = code;
  throw error;
}

function canonicalOrderPayload(lines: readonly KioskQuoteLineInput[], customerName?: string | null): { lines: KioskQuoteLineInput[]; customerName: string | null } {
  return {
    lines: canonicalKioskLines(lines),
    customerName: customerName?.trim() || null,
  };
}

function payloadHash(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function summaryOf(order: OrderRow, lines: Array<typeof kioskOrderLines.$inferSelect>): KioskOrderSummaryDto {
  return {
    id: order._id,
    number: order.number,
    ticket: order.ticket,
    businessDate: order.businessDate,
    status: effectiveKioskOrderStatus(order.status, order.expiresAt),
    estimatedTotal: order.estimatedTotal,
    currency: order.currency,
    placedAt: order.placedAt.toISOString(),
    expiresAt: order.expiresAt.toISOString(),
    payableUntil: order.payableUntil.toISOString(),
    handoverMode: order.handoverMode,
    lines: lines
      .sort((a, b) => a.position - b.position)
      .map((line) => ({ name: line.name, variantLabel: line.variantLabel, qty: line.qty, unitPrice: line.unitPrice, lineTotal: line.lineTotal })),
  };
}

async function loadSummary(executor: Executor, orderId: string, kioskId?: string): Promise<KioskOrderSummaryDto | null> {
  const conditions = [eq(kioskOrders._id, orderId)];
  if (kioskId) conditions.push(eq(kioskOrders.kioskId, kioskId));
  const [order] = await executor.select().from(kioskOrders).where(and(...conditions)).limit(1);
  if (!order) return null;
  const lines = await executor.select().from(kioskOrderLines).where(eq(kioskOrderLines.orderId, order._id));
  return summaryOf(order, lines);
}

async function findRequest(executor: Executor, kioskId: string, clientRequestId: string): Promise<OrderRow | null> {
  const [order] = await executor
    .select()
    .from(kioskOrders)
    .where(and(eq(kioskOrders.kioskId, kioskId), eq(kioskOrders.clientRequestId, clientRequestId)))
    .limit(1);
  return order ?? null;
}

function assertSamePayload(order: OrderRow, hash: string): void {
  if (order.requestPayloadHash !== hash) {
    conflict("This request ID was already used with a different order", "KIOSK_REQUEST_MISMATCH");
  }
}

/** Public pricing has no customer, discount, typed price, tax or permission input. */
export async function quoteKioskOrder(device: KioskDeviceDto, input: { lines: readonly KioskQuoteLineInput[] }): Promise<KioskQuoteDto> {
  const { lines, catalog } = await resolveKioskLines(device, input.lines);
  const quote = await quoteSaleTotal({
    locationId: device.locationId,
    lines: lines.map((line) => ({ productId: line.productId, variantId: line.variantId ?? null, qty: line.qty })),
    permissions: [],
  });
  return {
    currency: quote.currency,
    total: quote.total,
    lines: lines.map((line) => {
      const product = catalog.products.get(line.productId)!;
      const variant = line.variantId ? product.variants.find((entry) => entry._id === line.variantId) : undefined;
      // A combo's listed price is already its server-calculated part price at this branch.
      const unitPrice = product.combo ? product.price : (variant?.price ?? product.price);
      return {
        productId: line.productId,
        variantId: line.variantId ?? null,
        name: product.name,
        variantLabel: variant?.name ?? null,
        qty: line.qty,
        unitPrice,
        lineTotal: unitPrice * line.qty,
      };
    }),
  };
}

export async function kioskOrderById(device: KioskDeviceDto, id: string): Promise<KioskOrderSummaryDto> {
  const found = await loadSummary(getDb(), id, device.id);
  if (!found) throw new NotFoundError("Kiosk order");
  return found;
}

export async function kioskOrderByRequest(device: KioskDeviceDto, clientRequestId: string): Promise<KioskOrderSummaryDto> {
  const order = await findRequest(getDb(), device.id, clientRequestId);
  if (!order) throw new NotFoundError("Kiosk order");
  const found = await loadSummary(getDb(), order._id, device.id);
  if (!found) throw new NotFoundError("Kiosk order");
  return found;
}

/**
 * Create one immutable customer request. The kiosk row serializes its quota
 * and the unique `(kiosk_id, client_request_id)` index remains the final
 * race backstop. A replay is looked up before intake, rate and pricing so a
 * lost response never becomes a second order or depends on today's price.
 */
export async function placeKioskOrder(device: KioskDeviceDto, input: KioskPlaceOrderInput): Promise<{ order: KioskOrderSummaryDto; replay: boolean }> {
  const canonical = canonicalOrderPayload(input.lines, input.customerName);
  const hash = payloadHash(canonical);
  const prior = await findRequest(getDb(), device.id, input.clientRequestId);
  if (prior) {
    assertSamePayload(prior, hash);
    return { order: (await kioskOrderById(device, prior._id)), replay: true };
  }

  const settings = await getSettingsLean();
  requireKioskNewIntake(settings);
  const quote = await quoteKioskOrder(device, { lines: canonical.lines });
  const now = new Date();
  const pos = normalizePosSettings(settings.pos);
  const cutoff = kioskOrderCutoffs({
    placedAt: now,
    expiryMinutes: pos.kiosk.expiryMinutes,
    timeZone: settings.general?.timezone || "UTC",
  });

  return withTransaction("kiosk.place_order", async (tx) => {
    // A lock on the device is the quota mutex. Re-check idempotency after the
    // lock: concurrent taps wait here, then the loser reads the winner.
    const [activeKiosk] = await tx
      .select({ id: kiosks._id, active: kiosks.active })
      .from(kiosks)
      .where(eq(kiosks._id, device.id))
      .for("update")
      .limit(1);
    if (!activeKiosk?.active) conflict("This kiosk device is no longer active", "KIOSK_DEVICE_INVALID");

    const existing = await findRequest(tx, device.id, input.clientRequestId);
    if (existing) {
      assertSamePayload(existing, hash);
      const order = await loadSummary(tx, existing._id, device.id);
      if (!order) throw new NotFoundError("Kiosk order");
      return { order, replay: true };
    }

    const allowance = await checkRateLimit(`kiosk:${device.id}:orders`, { windowMs: 60_000, max: 6 });
    if (!allowance.allowed) throw new RateLimitError("Please wait before placing another order", allowance.resetIn);

    const [open] = await tx
      .select({ count: count() })
      .from(kioskOrders)
      .where(and(eq(kioskOrders.kioskId, device.id), eq(kioskOrders.status, "placed"), gt(kioskOrders.expiresAt, now)));
    if ((open?.count ?? 0) >= pos.kiosk.maxOpenPerKiosk) {
      conflict("This kiosk has reached its open-order limit", "KIOSK_OPEN_ORDER_LIMIT");
    }

    const orderId = newId();
    const [number, ticket] = await Promise.all([
      nextDocumentNumber({ kind: "kiosk-order", prefix: "KIO-", tx }),
      nextKioskTicket({ locationId: device.locationId, businessDate: cutoff.businessDate, tx }),
    ]);
    await tx.insert(kioskOrders).values({
      _id: orderId,
      number,
      ticket,
      businessDate: cutoff.businessDate,
      locationId: device.locationId,
      kioskId: device.id,
      status: "placed",
      customerName: canonical.customerName,
      currency: quote.currency,
      estimatedTotal: quote.total,
      placedAt: now,
      expiresAt: cutoff.expiresAt,
      payableUntil: cutoff.payableUntil,
      handoverMode: pos.kiosk.handover,
      clientRequestId: input.clientRequestId,
      requestPayloadHash: hash,
    });
    await tx.insert(kioskOrderLines).values(quote.lines.map((line, position) => {
      return {
        _id: newId(),
        orderId,
        position,
        productId: line.productId,
        variantId: line.variantId,
        // From the accepted server catalogue, never from device input.
        name: line.name,
        variantLabel: line.variantLabel,
        qty: line.qty,
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
      };
    }));
    const order = await loadSummary(tx, orderId, device.id);
    if (!order) throw new NotFoundError("Kiosk order");
    return { order, replay: false };
  });
}
