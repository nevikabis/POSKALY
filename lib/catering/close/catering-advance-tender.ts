import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { ctrEventReceipts, ctrEvents, customerReceipts } from "@/lib/pg/schema";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { quantizeToCurrency } from "@/lib/intl/money";
import { isValidId } from "@/lib/ids";
import { registerTenderKind } from "@/lib/port-shims/tender-settlement";
import { applyAdvanceToCateringSaleInTx } from "@/lib/receivables/customer-receipts";
import { registerSaleHooks, type SaleHookContext } from "@/lib/sales/sale-hooks";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import type { CateringActor } from "../catering-actor";
import { cateringOn } from "../catering-actor";
import { lockEventInTx } from "../events/event-read";
import { setEventStatusInTx } from "../events/event-status";
import { heldOf } from "../payments/event-receipts";

/**
 * Catering port (posmic C2, D-806; the hotel's room-charge pattern, lib/hotel/folio/room-charge-tender.ts): a catering event's
 * final bill is one back-office sale through Posify's `createSale` (source `catering_event`, close-event.ts), not posmic's
 * `cateringEvent` option.
 *
 * - **`catering_advance`**, a module tender outside Settings → Payments: the event's received advances pay the bill first. Its
 *   validate caps it at what the event still holds and the sale's total; its settle (in the sale's transaction) applies each
 *   receipt's advance to the sale, oldest first (`applyAdvanceToCateringSaleInTx`, keyed by the row: Dr customer advances /
 *   Cr receivables), and the row's `applied_amount` grows. The tender itself posts to receivables (lib/accounting/postings.ts),
 *   so the two net to Dr customer advances / Cr the sale. Never voided: the event is closed by the sale.
 * - **The close**, a sale hook: a sale of source `catering_event` closes its event in the same transaction (the restaurant's
 *   sale-hook pattern): the event must still be `served` with no sale, it names the sale (`sale_id`, `close_key`) and becomes
 *   `closed`. The person who closes is handed over by close-event.ts by the sale's key (`pendingCloses`), for the status
 *   change's actor and the Activity log.
 */
export const CATERING_ADVANCE_TENDER = "catering_advance" as TenderKind;
export const CATERING_EVENT_SOURCE = "catering_event";

/** The closing person by the sale's key, set by closeEvent around its createSale (one request, one process). */
export const pendingCloses = new Map<string, { eventId: string; actor: CateringActor }>();

interface AdvanceMeta {
  eventId?: unknown;
}

const metaOf = (value: unknown): AdvanceMeta => (value && typeof value === "object" ? (value as AdvanceMeta) : {});

/** What the event's received payments still hold (not applied, kept or owed back), capped by each receipt's open advance. */
export async function eventAdvanceHeld(eventId: string, executor: Pick<typeof db, "select"> = db): Promise<number> {
  const rows = await executor
    .select({ row: ctrEventReceipts, open: customerReceipts.unallocatedAmount, status: customerReceipts.status })
    .from(ctrEventReceipts)
    .leftJoin(customerReceipts, eq(customerReceipts._id, ctrEventReceipts.receiptId))
    .where(and(eq(ctrEventReceipts.eventId, eventId), eq(ctrEventReceipts.status, "received")));
  return rows.reduce((sum, { row, open, status }) => sum + Math.min(heldOf(row), status === "posted" ? Number(open ?? 0) : 0), 0);
}

registerTenderKind({
  kind: CATERING_ADVANCE_TENDER,
  online: true,
  drawer: false,
  requiresCustomer: true,
  reference: false,
  channels: ["backoffice"],
  enabledBy: () => cateringOn(),

  async validate(tender, context) {
    if (context.offlineReplay) throw new ValidationError("A catering event's advance is applied online only");
    if (context.context?.source !== CATERING_EVENT_SOURCE) throw new ValidationError("A catering event's advance pays its own final bill only");
    const meta = metaOf(tender.meta);
    if (typeof meta.eventId !== "string" || !isValidId(meta.eventId)) throw new ValidationError("The advance names no event");
    const [event] = await db.select({ customerId: ctrEvents.customerId, locationId: ctrEvents.locationId }).from(ctrEvents).where(eq(ctrEvents._id, meta.eventId.toLowerCase())).limit(1);
    if (!event || event.locationId !== context.context?.locationId) throw new ValidationError("This event is not the branch's");
    if (!context.customer || String(context.customer.id) !== String(event.customerId)) throw new ValidationError("The advance pays its own customer's bill only");
    const held = quantizeToCurrency(await eventAdvanceHeld(meta.eventId.toLowerCase()), context.currency);
    const amount = quantizeToCurrency(Math.min(Number(tender.amount), held, context.total), context.currency);
    if (!(amount > 0)) throw new ValidationError("The event holds no advance to apply");
    return { kind: tender.kind, amount, meta: { eventId: meta.eventId.toLowerCase() } };
  },

  async settle(tender, context) {
    if (tender.settlement && typeof tender.settlement.eventId === "string") return tender.settlement;
    const meta = metaOf(tender.meta);
    if (typeof meta.eventId !== "string") throw new ValidationError("The advance names no event");
    const eventId = meta.eventId;
    const q = (value: number) => quantizeToCurrency(value, context.currency);
    const rows = await context.tx
      .select()
      .from(ctrEventReceipts)
      .where(and(eq(ctrEventReceipts.eventId, eventId), eq(ctrEventReceipts.status, "received")))
      .orderBy(asc(ctrEventReceipts.createdAt), asc(ctrEventReceipts._id))
      .for("update");
    let left = q(tender.amount);
    for (const row of rows) {
      if (!(left > 0) || !row.receiptId) break;
      const [receipt] = await context.tx.select({ open: customerReceipts.unallocatedAmount }).from(customerReceipts).where(eq(customerReceipts._id, row.receiptId)).limit(1);
      const amount = q(Math.min(left, heldOf(row), Number(receipt?.open ?? 0)));
      if (!(amount > 0)) continue;
      await applyAdvanceToCateringSaleInTx(context.tx, {
        receiptId: row.receiptId,
        sale: { _id: String(context.sale._id), number: context.sale.number, locationId: context.sale.locationId },
        amount,
        by: { userId: context.operator.id, name: context.operator.name ?? "" },
        key: `catering-close:${row._id}`,
        now: context.now,
      });
      await context.tx.update(ctrEventReceipts).set({ appliedAmount: q(Number(row.appliedAmount) + amount), updatedAt: context.now }).where(eq(ctrEventReceipts._id, row._id));
      left = q(left - amount);
    }
    if (left > 0) throw new ConflictError("The event's advance changed meanwhile. Preview the bill again.");
    return { eventId, applied: q(tender.amount) };
  },

  async reverse() {
    throw new ConflictError("A catering event's final bill is not voided: the event is closed by it");
  },
});

async function closeOnSale(context: SaleHookContext): Promise<void> {
  const input = (context.input ?? {}) as { source?: unknown; clientRequestId?: unknown };
  if (input.source !== CATERING_EVENT_SOURCE) return;
  const key = String(input.clientRequestId ?? "");
  const pending = pendingCloses.get(key);
  if (!pending) throw new ConflictError("A catering event's final bill is made from the event");
  const locked = await lockEventInTx(context.tx, pending.eventId);
  if (locked.status === "closed" || locked.saleId) throw new ConflictError(`Event ${locked.number} is closed already`);
  if (locked.status !== "served") throw new ConflictError("Close the event once its last session is served");
  const sale = context.sale;
  await context.tx.update(ctrEvents).set({ saleId: String(sale._id), closeKey: key, updatedAt: context.now }).where(eq(ctrEvents._id, locked._id));
  await setEventStatusInTx(context.tx, locked._id, "closed", pending.actor, `Billed: sale ${sale.number}`);
  const advance = sale.tenders.filter((tender) => tender.method === CATERING_ADVANCE_TENDER).reduce((sum, tender) => sum + Number(tender.amount), 0);
  await audit(
    pending.actor.audit,
    { action: "UPDATE", resource: "cateringPayment", resourceId: locked._id, resourceName: locked.number, metadata: { event: "closed", sale: sale.number, total: Number(sale.total), advanceApplied: advance, due: Number(sale.due ?? 0) } },
    { tx: context.tx },
  );
}

registerSaleHooks({ name: "catering", onSale: { inTransaction: closeOnSale } });
