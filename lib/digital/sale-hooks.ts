import { and, count, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codes, digitalItems, provisionEndpoints } from "@/lib/pg/schema";
import { ValidationError } from "../api/errors";
import { registerSaleHooks } from "../sales/sale-hooks";
import "./digital-jobs";
import { digitalGoodsOn } from "./digital-actor";
import { afterSaleFulfilment, makeFulfilments, type SaleFulfilmentResult } from "./fulfilment";
import { itemIsReady } from "./digital-rules";
import { checkDigitalLimitsBeforeSale } from "./daily-limits";
import { queueRevokedNotices, revokeFulfilments } from "./revocation";

/**
 * CG3 W3-T7 (G9.1 to G9.3; F9, F10): digital goods on the sale's lifecycle (sales/sale-hooks.ts), each inside the sale's, the
 * return's or the void's own transaction (`fulfilment.ts` and `revocation.ts` have the rules):
 *
 * - **before a sale** (`validateSaleInput`): a digital line whose product has no delivery set up, or whose pool has fewer
 *   codes than the line needs, refuses the sale ("Steam card 50 USD is not set up for delivery"): money is never taken for
 *   something that cannot be delivered;
 * - **before a sale**, BT T3 (D-773): a customer blocked from digital items, or a line over its item's daily limit per customer,
 *   refuses the sale (a digital goods shop's, `digital.review`; `daily-limits.ts`);
 * - **a sale**: one fulfilment per unit; a code is taken with a row lock, so two sales cannot share one; a delivery that
 *   needs the network is queued as a job in the same transaction;
 * - **a return** of a digital line, **a void** of the sale: the units taken back are revoked (code `revoked`, link dead, the
 *   provider told, credit reversed).
 *
 * Registered from `sales/tender-modules.ts` (join note). A business whose plan leaves digital goods out is untouched.
 *
 * NT (D-660): once a return or a void committed, the customer hears which items it revoked (`digital_revoked`, one notice a
 * sale line), best effort.
 */

const pending = new Map<string, SaleFulfilmentResult>();
/** The units a return's or a void's transaction revoked, keyed by the return (or the voided sale), until its commit. */
const revokedBy = new Map<string, string[]>();

registerSaleHooks({
  name: "digital-goods",
  async validateSaleInput({ input, lines, now, context, buyer }) {
    const digital = lines.filter((line) => line.kind === "digital");
    if (digital.length === 0 || !(await digitalGoodsOn())) return;
    // BT T3 Digital Goods (D-773): a blocked customer, or a line over its daily limit, is refused before money is taken (online;
    // an offline sale was paid at the till, so its units are held in the sale's transaction instead).
    if (!context.offlineReplay) await checkDigitalLimitsBeforeSale({ lines: digital, customerId: input.customerId ?? null, customerName: buyer?.name ?? null, now });
    const db = getDb();
    const items = await db.select().from(digitalItems).where(inArray(digitalItems.productId, [...new Set(digital.map((line) => line.productId))]));
    const endpoints = items.length ? await db.select({ itemId: provisionEndpoints.itemId }).from(provisionEndpoints).where(inArray(provisionEndpoints.itemId, items.map((item) => item._id))) : [];
    const needed = new Map<string, number>();
    for (const line of digital) {
      const item = items.find((entry) => entry.productId === line.productId);
      const ready = item ? itemIsReady({ delivery: item.delivery, poolId: item.poolId, fileKey: item.fileKey, hasEndpoint: endpoints.some((entry) => entry.itemId === item._id), creditAmount: item.creditAmount, creditUnit: item.creditUnit }) : false;
      if (!item || !ready) throw new ValidationError({ lines: [`${line.name} is not set up for delivery. Set it up under Products, Digital goods.`] });
      if (item.delivery === "code" && item.poolId) needed.set(item.poolId, (needed.get(item.poolId) ?? 0) + Math.max(1, Math.floor(line.qty)));
    }
    const today = now.toISOString().slice(0, 10);
    for (const [poolId, units] of needed) {
      const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(codes).where(and(eq(codes.poolId, poolId), eq(codes.status, "available"), or(isNull(codes.expiresOn), gte(codes.expiresOn, today))));
      if (n < units) {
        const name = digital.find((line) => items.find((entry) => entry.productId === line.productId)?.poolId === poolId)?.name ?? "This item";
        throw new ValidationError({ lines: [`${name} has only ${n} codes left`] });
      }
    }
  },
  onSale: {
    async inTransaction({ sale, tx, now, offlineReplay }) {
      if (!sale.lines.some((line) => line.kind === "digital")) return;
      if (!(await digitalGoodsOn())) return;
      pending.set(sale._id, await makeFulfilments(tx, sale, now, { offlineReplay }));
    },
    async afterCommit({ sale, now }) {
      const result = pending.get(sale._id);
      pending.delete(sale._id);
      if (result) await afterSaleFulfilment(result, now).catch((error) => console.error("[digital] after-sale notices failed", error));
    },
  },
  onReturn: {
    async inTransaction({ sale, saleReturn, tx, now }) {
      const lines = saleReturn.lines.filter((line) => line.kind === "digital").map((line) => ({ saleLineId: line.saleLineId, qty: line.qty }));
      if (lines.length > 0) revokedBy.set(`return:${saleReturn._id}`, (await revokeFulfilments(tx, { saleId: sale._id, lines }, now)).revoked);
    },
    async afterCommit({ saleReturn }) {
      const revoked = revokedBy.get(`return:${saleReturn._id}`);
      revokedBy.delete(`return:${saleReturn._id}`);
      if (revoked?.length) await queueRevokedNotices(revoked);
    },
  },
  onVoid: {
    async inTransaction({ sale, tx, now }) {
      if (sale.lines.some((line) => line.kind === "digital")) revokedBy.set(`void:${sale._id}`, (await revokeFulfilments(tx, { saleId: sale._id }, now)).revoked);
    },
    async afterCommit({ sale }) {
      const revoked = revokedBy.get(`void:${sale._id}`);
      revokedBy.delete(`void:${sale._id}`);
      if (revoked?.length) await queueRevokedNotices(revoked);
    },
  },
});
