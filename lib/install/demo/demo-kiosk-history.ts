import "server-only";

import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { newId } from "@/lib/ids";
import { addDays, businessDay, dayStart } from "@/lib/dates/business-time";
import { nextDocumentNumber } from "@/lib/numbering";
import { getDb } from "@/lib/pg/client";
import { kioskOrderLines, kioskOrders, sales } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { createSale } from "@/lib/sales/create-sale";
import { cancelStaffKioskOrder } from "@/lib/kiosk/staff-orders";
import { claimKioskOrder } from "@/lib/kiosk/order-claims";
import { fulfillKioskOrder } from "@/lib/kiosk/fulfillment";
import { quoteKioskOrder } from "@/lib/kiosk/orders";
import { kioskOrderCutoffs } from "@/lib/kiosk/order-status";
import { nextKioskTicket } from "@/lib/kiosk/ticket-number";
import type { KioskDeviceDto, KioskHandoverMode, KioskQuoteLineInput } from "@/lib/kiosk/contracts";
import type { PosActor } from "@/lib/pos/pos-actor";
import type { DemoShop } from "@/lib/install/demo/demo-shop";
import { setClockTo } from "@/lib/install/demo/virtual-clock";

/** The 14-day kiosk example contains successful handovers plus the two unpaid terminal states. */
export const DEMO_KIOSK_ORDER_COUNTS = { total: 20, handedOver: 12, cancelled: 4, expired: 4 } as const;

type DemoKioskActor = PosActor;

function at(day: string, hhmm: string, timeZone: string): Date {
  const [hour, minute] = hhmm.split(":").map(Number);
  return new Date(dayStart(day, timeZone).getTime() + ((hour ?? 0) * 60 + (minute ?? 0)) * 60_000);
}

/**
 * The demo's actual kiosk history. It writes the immutable public snapshot,
 * then uses the same claim, POS settlement and fulfilment services as staff.
 * New intake stays disabled: these fixtures never need a paired device token.
 */
export async function writeDemoKioskHistory(input: { shop: DemoShop; until: Date; actor: DemoKioskActor; serviceProductId: string }): Promise<void> {
  const { shop, actor } = input;
  const kiosk = shop.kiosks[0];
  if (!kiosk) throw new Error("The demo needs its unpaired Bakery kiosk");
  const registerId = shop.registers.find((register) => register.locationId === kiosk.locationId)?._id;
  if (!registerId) throw new Error("The demo kiosk needs a register at its branch");
  const device: KioskDeviceDto = { id: kiosk._id, kind: kiosk.kind, locationId: kiosk.locationId, defaultLocale: kiosk.defaultLocale, enabled: true };
  const today = businessDay(input.until, shop.business.timezone);
  const days = Array.from({ length: 14 }, (_, index) => addDays(today, index - 13));
  const lines: KioskQuoteLineInput[] = [{ productId: input.serviceProductId, qty: 1 }];

  async function place(index: number, placedAt: Date, handoverMode: KioskHandoverMode) {
    setClockTo(placedAt);
    const quote = await quoteKioskOrder(device, { lines });
    const cutoff = kioskOrderCutoffs({ placedAt, expiryMinutes: 30, timeZone: shop.business.timezone });
    const orderId = newId();
    const clientRequestId = `demo-kiosk-order-${index}`;
    const requestPayloadHash = createHash("sha256")
      .update(JSON.stringify({ lines, customerName: null }))
      .digest("hex");
    await withTransaction("demo.kiosk.place", async (tx) => {
      const [number, ticket] = await Promise.all([
        nextDocumentNumber({ kind: "kiosk-order", prefix: "KIO-", tx }),
        nextKioskTicket({ locationId: kiosk.locationId, businessDate: cutoff.businessDate, tx }),
      ]);
      await tx.insert(kioskOrders).values({
        _id: orderId,
        number,
        ticket,
        businessDate: cutoff.businessDate,
        locationId: kiosk.locationId,
        kioskId: kiosk._id,
        status: "placed",
        customerName: null,
        currency: quote.currency,
        estimatedTotal: quote.total,
        placedAt,
        expiresAt: cutoff.expiresAt,
        payableUntil: cutoff.payableUntil,
        handoverMode,
        clientRequestId,
        requestPayloadHash,
        createdAt: placedAt,
        updatedAt: placedAt,
      });
      await tx.insert(kioskOrderLines).values(
        quote.lines.map((line, position) => ({
          _id: newId(),
          orderId,
          position,
          productId: line.productId,
          variantId: line.variantId,
          name: line.name,
          variantLabel: line.variantLabel,
          qty: line.qty,
          unitPrice: line.unitPrice,
          lineTotal: line.lineTotal,
        })),
      );
    });
    return { orderId, quote };
  }

  for (let index = 0; index < DEMO_KIOSK_ORDER_COUNTS.total; index += 1) {
    const placedAt = at(days[index % days.length]!, `${String(10 + (index % 5)).padStart(2, "0")}:15`, shop.business.timezone);
    const handoverMode: KioskHandoverMode = index % 2 === 0 ? "at_payment" : "separate";
    const { orderId, quote } = await place(index, placedAt, handoverMode);

    if (index < DEMO_KIOSK_ORDER_COUNTS.handedOver) {
      const claimAt = new Date(placedAt.getTime() + 60_000);
      setClockTo(claimAt);
      const cartSessionId = `demo-kiosk-cart-${index}`;
      const claim = await claimKioskOrder({ actor, orderId, registerId, cartSessionId, now: claimAt });
      const sale = await createSale(
        {
          channel: "pos",
          registerId,
          clientRequestId: `demo-kiosk-sale-${index}`,
          lines,
          tenders: [{ kind: "card", amount: quote.total }],
          kioskOrderId: orderId,
          kioskClaimToken: claim.token,
          kioskCartSessionId: cartSessionId,
        },
        actor,
      );
      if (sale.sale.total !== quote.total) throw new Error(`Demo kiosk order ${index} did not settle at its saved amount`);
      if (handoverMode === "separate") {
        const readyAt = new Date(claimAt.getTime() + 2 * 60_000);
        const handedOverAt = new Date(claimAt.getTime() + 4 * 60_000);
        await fulfillKioskOrder({ actor, registerId, orderId, action: "ready", now: readyAt });
        await fulfillKioskOrder({ actor, registerId, orderId, action: "hand_over", now: handedOverAt });
      }
      continue;
    }

    if (index < DEMO_KIOSK_ORDER_COUNTS.handedOver + DEMO_KIOSK_ORDER_COUNTS.cancelled) {
      const claimAt = new Date(placedAt.getTime() + 60_000);
      setClockTo(claimAt);
      const cartSessionId = `demo-kiosk-cancel-${index}`;
      const claim = await claimKioskOrder({ actor, orderId, registerId, cartSessionId, now: claimAt });
      await cancelStaffKioskOrder({
        actor,
        registerId,
        orderId,
        cartSessionId,
        claimToken: claim.token,
        reason: "Customer cancelled at the counter",
        now: new Date(claimAt.getTime() + 60_000),
      });
      continue;
    }

    // This is exactly the write the housekeeping job makes after the saved
    // expiry; the order has no sale or claim and remains an unpaid example.
    const expiredAt = new Date(placedAt.getTime() + 31 * 60_000);
    await getDb().update(kioskOrders).set({ status: "expired", updatedAt: expiredAt }).where(eq(kioskOrders._id, orderId));
  }

  const linked = await getDb()
    .select({ orderId: kioskOrders._id, estimatedTotal: kioskOrders.estimatedTotal, saleId: sales._id, saleTotal: sales.total, paidAt: kioskOrders.paidAt, soldAt: sales.soldAt })
    .from(kioskOrders)
    .innerJoin(sales, eq(kioskOrders.saleId, sales._id))
    .where(eq(kioskOrders.kioskId, kiosk._id));
  if (linked.length !== DEMO_KIOSK_ORDER_COUNTS.handedOver || linked.some((row) => row.estimatedTotal !== row.saleTotal || row.paidAt?.getTime() !== row.soldAt.getTime())) {
    throw new Error("Demo kiosk sale links do not match the order amount and timestamp");
  }
}
