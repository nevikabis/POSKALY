import { dispatchNotification, staffRecipients } from "../notifications/dispatch";

/**
 * CG3 W3-T7 (F9 steps 4 and 6; DG5 "Alert"): the two things a shop is told about digital goods, as in-app notices to
 * whoever holds `digital.manage` (the type is the general `system` one; the notification vocabulary needs no new key).
 * Never throws: a notice must not fail the delivery or the import that raised it. `dedupeKey` makes each go out once.
 */

export async function notifyLowPool(pool: { id: string; name: string; left: number }, day: string): Promise<void> {
  try {
    await dispatchNotification({
      type: "system",
      recipients: await staffRecipients({ permission: "digital.manage" }).catch(() => []),
      link: `/products/digital/pools/${pool.id}`,
      data: { poolId: pool.id, left: pool.left },
      dedupeKey: `digital_pool_low:${pool.id}:${day}`,
      render: (t) => ({
        title: t("cg3Dg.alerts.lowPoolTitle", "A code pool is running low"),
        message: t("cg3Dg.alerts.lowPool", "{pool} has {left} codes left", { pool: pool.name, left: pool.left }),
      }),
    });
  } catch (error) {
    console.error("[digital] could not send the low-pool notice", error);
  }
}

export async function notifyDeliveryFailed(input: { fulfilmentId: string; product: string; saleNumber: string }): Promise<void> {
  try {
    await dispatchNotification({
      type: "system",
      recipients: await staffRecipients({ permission: "digital.manage" }).catch(() => []),
      link: "/products/digital/fulfilments",
      data: { fulfilmentId: input.fulfilmentId },
      dedupeKey: `digital_delivery_failed:${input.fulfilmentId}`,
      render: (t) => ({
        title: t("cg3Dg.alerts.failedTitle", "A digital delivery failed"),
        message: t("cg3Dg.alerts.failed", "Delivery of {product} for {sale} failed", { product: input.product, sale: input.saleNumber }),
      }),
    });
  } catch (error) {
    console.error("[digital] could not send the failed-delivery notice", error);
  }
}

/** BT T2 Digital Goods (D-772): a sale's digital items wait for review: told to whoever holds `digital.approve`, once a sale. */
export async function notifyHeldForReview(input: { saleId: string; saleNumber: string; units: number }): Promise<void> {
  try {
    await dispatchNotification({
      type: "system",
      recipients: await staffRecipients({ permission: "digital.approve" }).catch(() => []),
      link: "/products/digital/review",
      data: { saleId: input.saleId, units: input.units },
      dedupeKey: `digital_held:${input.saleId}`,
      render: (t) => ({
        title: t("digitalReview.alertTitle", "A digital order waits for review"),
        message: t("digitalReview.alert", "{sale}: {units} digital items are held until someone approves them", { sale: input.saleNumber, units: input.units }),
      }),
    });
  } catch (error) {
    console.error("[digital] could not send the held-for-review notice", error);
  }
}
