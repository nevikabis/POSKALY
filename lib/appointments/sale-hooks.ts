import "server-only";

import { and, asc, desc, eq, exists, inArray, isNull, ne } from "drizzle-orm";
import { appointmentItems, appointments, labOrderItems, labOrders } from "@/lib/pg/schema";
import { registerSaleHooks } from "@/lib/sales/sale-hooks";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { linkAppointmentSale } from "./appointment-sale";
import { billLabItemsOfSale } from "@/lib/clinic/lab-orders";

/**
 * BT port wave 5: what posmic's create-sale did for appointments and lab orders, as a Posify sale hook (Posify's sale
 * path is not copied). Posmic's sale named the appointment (`appointmentId`) and the lab order (`labOrderId`) the till
 * took over; a Posify hook sees the saved sale only, so it finds them by the sale's customer and its lines:
 *
 * - the customer's newest appointment at the sale's branch, checked in, started or completed and not sold yet, whose every
 *   service is a line of the sale, takes the sale (`linkAppointmentSale`): its provider's commission and the doctor's
 *   share count it;
 * - the customer's lab orders with unbilled tests the sale charged bill them (`billLabItemsOfSale`: one test per unit of a
 *   line of its product, never twice, writing the line that charged it). Clinic port B (posmic CLN-B, D-942): across every
 *   such order, oldest first, so one bill per patient (Lab → To bill, or "Bill the visit") bills all its tests. Posify's
 *   sale names no lab order or test, so a test already billed is skipped rather than refusing the sale.
 *
 * In the sale's transaction, so both commit with the sale. Only for a business type with appointments; an offline
 * replay links nothing (posmic's rule).
 */
registerSaleHooks({
  name: "appointments",
  onSale: {
    inTransaction: async ({ sale, tx, now, offlineReplay }) => {
      if (offlineReplay || !sale.customerId || sale.lines.length === 0) return;
      if (!(await tenantHasFeature("appointments.booking"))) return;
      const sold = new Set(sale.lines.map((line) => String(line.productId)));
      const saleId = String(sale._id);

      const open = await tx
        .select({ id: appointments._id })
        .from(appointments)
        .where(
          and(
            eq(appointments.customerId, sale.customerId),
            eq(appointments.locationId, String(sale.locationId)),
            isNull(appointments.saleId),
            inArray(appointments.status, ["checked_in", "in_progress", "completed"]),
          ),
        )
        .orderBy(desc(appointments.startsAt))
        .limit(10);
      for (const row of open) {
        const items = await tx.select({ productId: appointmentItems.productId }).from(appointmentItems).where(eq(appointmentItems.appointmentId, row.id));
        if (items.length > 0 && items.every((item) => sold.has(item.productId))) {
          await linkAppointmentSale(tx, row.id, saleId, sale.customerId);
          break;
        }
      }

      const orders = await tx
        .select({ id: labOrders._id })
        .from(labOrders)
        .where(
          and(
            eq(labOrders.customerId, sale.customerId),
            ne(labOrders.status, "cancelled"),
            exists(
              tx
                .select({ id: labOrderItems._id })
                .from(labOrderItems)
                .where(and(eq(labOrderItems.orderId, labOrders._id), isNull(labOrderItems.saleId), ne(labOrderItems.status, "cancelled"), inArray(labOrderItems.productId, [...sold]))),
            ),
          ),
        )
        .orderBy(asc(labOrders.createdAt))
        .limit(20);
      // Clinic port B: one call across the orders, so each unit of a line pays one test only (oldest order first).
      if (orders.length > 0) await billLabItemsOfSale(tx, { orderIds: orders.map((order) => order.id) }, saleId, sale.customerId, now);
    },
  },
});
