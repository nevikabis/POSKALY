import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codes, customers, digitalItems, digitalReplacements, fulfilments, sales } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { DIGITAL_FULFIL, enqueueInTx } from "@/lib/port-shims/jobs";
import { isDuplicateKeyError } from "../accounting/books-db";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { newId } from "../ids";
import { notifyLowPool } from "./digital-alerts";
import { assertDigitalOn, auditDigital, type DigitalActor } from "./digital-actor";
import { DEFAULT_CHANNELS } from "./digital-items";
import { maskDestination, receiptLineFor, usableChannels } from "./digital-rules";
import { markCodeSold, takeCode } from "./code-pools";
import { cleanKey, cleanReason, replaceRefusal } from "./cost-rules";
import { DIGITAL_REPLACEMENT_EVENT } from "./digital-postings";
import { downloadUrlOf } from "./fulfilment";
import { assertReviewOn } from "./review-rules";

/**
 * BT T5 Digital Goods (D-762): a sold code the customer says does not work is replaced, in one transaction, by someone with
 * `digital.claims` in a digital goods shop (the type-only feature `digital.review`):
 *
 * - the old code becomes `defective` with the reason, its delivery cleared (`defect_fulfilment_id` keeps where it went);
 * - a new code of the **same pool** is taken for the same delivery (row lock, `skip locked`: never one another sale holds) and sold;
 *   none left refuses the whole replacement (409 `pool_empty`) and nothing changes;
 * - the delivery goes back to `pending` with its receipt line naming the new code, and the `digital.fulfil` job is queued in the
 *   same transaction: the worker sends it on the item's channels exactly as a first delivery (the receipt reprint carries it);
 * - one `digital_replacements` row, keyed by the caller's idempotency key: a retry with the same key answers the same replacement
 *   and takes nothing more. A costed new code posts `digital_replacement` (Dr cost of goods, Cr inventory) after commit.
 *
 * A held, rejected or refunded delivery is refused (`held`, `rejected`, `revoked`); only a code delivery can be replaced (`not_code`).
 */

export interface ReplacementView {
  id: string;
  fulfilmentId: string;
  saleId: string;
  oldCode: { id: string; mask: string };
  newCode: { id: string; mask: string };
  reason: string;
  unitCost: number | null;
  createdAt: string;
  /** True when this answer is an earlier replacement with the same key. */
  replayed: boolean;
}

async function viewOf(row: typeof digitalReplacements.$inferSelect, replayed: boolean): Promise<ReplacementView> {
  const db = getDb();
  const [oldCode] = await db.select({ mask: codes.mask }).from(codes).where(eq(codes._id, row.oldCodeId)).limit(1);
  const [newCode] = await db.select({ mask: codes.mask }).from(codes).where(eq(codes._id, row.newCodeId)).limit(1);
  return {
    id: row._id,
    fulfilmentId: row.fulfilmentId,
    saleId: row.saleId,
    oldCode: { id: row.oldCodeId, mask: oldCode?.mask ?? "" },
    newCode: { id: row.newCodeId, mask: newCode?.mask ?? "" },
    reason: row.reason,
    unitCost: row.unitCost === null ? null : Number(row.unitCost),
    createdAt: row.createdAt.toISOString(),
    replayed,
  };
}

async function byKey(key: string) {
  const [row] = await getDb().select().from(digitalReplacements).where(eq(digitalReplacements.idempotencyKey, key)).limit(1);
  return row ?? null;
}

const REFUSALS: Record<string, string> = {
  not_code: "Only a code can be replaced",
  held: "This order waits for review: approve it first",
  rejected: "This order was rejected in review, so nothing was sent to replace",
  revoked: "This purchase was refunded, so its code cannot be replaced",
};

export async function replaceDefectiveCode(fulfilmentId: string, input: { reason: string; idempotencyKey: string }, actor: DigitalActor, now: Date = new Date()): Promise<ReplacementView> {
  await assertDigitalOn();
  await assertReviewOn();
  const reason = cleanReason(input.reason);
  if (!reason) throw new ValidationError({ reason: ["Say what is wrong with the code"] });
  const key = cleanKey(input.idempotencyKey);
  if (!key) throw new ValidationError({ idempotencyKey: ["Send a key of 8 to 80 letters, digits or :_.-"] });
  const earlier = await byKey(key);
  if (earlier) {
    if (earlier.fulfilmentId !== fulfilmentId) throw new ConflictError("This key was used for another replacement", { digitalRefusal: "key_reused" });
    return viewOf(earlier, true);
  }
  let lowNotice: { poolId: string; name: string; left: number } | null = null;
  try {
    const row = await withTransaction("digital.codes.replace", async (tx) => {
      const [f] = await tx.select().from(fulfilments).where(eq(fulfilments._id, fulfilmentId)).limit(1).for("update");
      if (!f) throw new NotFoundError("Delivery");
      const refusal = replaceRefusal(f);
      if (refusal) throw new ConflictError(REFUSALS[refusal]!, { digitalRefusal: refusal });
      const [old] = await tx.select().from(codes).where(and(eq(codes.fulfilmentId, f._id), eq(codes.status, "sold"))).limit(1).for("update");
      if (!old) throw new ConflictError("No code of this delivery was sent yet", { digitalRefusal: "no_code" });
      // The old code leaves the delivery first (one code per delivery), then the new one is taken from the same pool.
      await tx
        .update(codes)
        .set({ status: "defective", defectiveAt: now, defectReason: reason, defectFulfilmentId: f._id, fulfilmentId: null, updatedAt: now })
        .where(eq(codes._id, old._id));
      const taken = await takeCode(tx, old.poolId, { fulfilmentId: f._id, saleId: f.saleId, saleLineId: f.saleLineId, customerId: f.customerId }, now);
      if (!taken) throw new ConflictError("No codes are left in the pool to replace it with", { digitalRefusal: "pool_empty" });
      lowNotice = taken.lowNotice;
      await markCodeSold(tx, taken.codeId, now);
      await tx.update(codes).set({ replacementOf: old._id }).where(eq(codes._id, taken.codeId));

      const [item] = await tx.select().from(digitalItems).where(eq(digitalItems._id, f.itemId)).limit(1);
      const [customer] = f.customerId ? await tx.select({ phone: customers.phone, email: customers.email }).from(customers).where(eq(customers._id, f.customerId)).limit(1) : [];
      const channels = item ? usableChannels(item.channels ?? DEFAULT_CHANNELS, customer ? { phone: customer.phone ?? null, email: customer.email ?? null, hasPortal: true } : null) : [];
      const receiptLine = item
        ? receiptLineFor({
            delivery: "code",
            product: f.productName,
            code: taken.code,
            printOnReceipt: item.printOnReceipt,
            sentTo: channels.includes("sms") ? maskDestination(customer?.phone) : null,
            link: null,
            until: f.linkExpiresAt ? f.linkExpiresAt.toISOString().slice(0, 10) : null,
            amount: null,
          })
        : f.receiptLine;
      await tx
        .update(fulfilments)
        .set({ status: "pending", tries: 0, nextTryAt: now, lastError: null, deliveredAt: null, receiptLine, updatedAt: now })
        .where(eq(fulfilments._id, f._id));

      const [sale] = await tx.select({ locationId: sales.locationId }).from(sales).where(eq(sales._id, f.saleId)).limit(1);
      const id = newId();
      const [written] = await tx
        .insert(digitalReplacements)
        .values({ _id: id, fulfilmentId: f._id, saleId: f.saleId, oldCodeId: old._id, newCodeId: taken.codeId, reason, unitCost: taken.unitCost, locationId: f.locationId ?? sale?.locationId ?? null, idempotencyKey: key, createdBy: actor.userId })
        .returning();
      await enqueueInTx(tx, DIGITAL_FULFIL, { v: 1, fulfilmentId: f._id }, { singletonKey: `digital-fulfil:${f._id}:replace:${id}` });
      if (taken.unitCost !== null && taken.unitCost > 0) await enqueueAccountingPost(tx, DIGITAL_REPLACEMENT_EVENT, id);
      await auditDigital(actor, "UPDATE", "fulfilment", f._id, f.productName, `Replaced a defective code (${old.mask}) for ${f.saleNumber}: ${reason}`, {
        tx,
        before: { code: old.mask, status: "sold" },
        after: { code: taken.mask, oldStatus: "defective", reason },
      });
      return written!;
    });
    if (lowNotice) {
      const notice = lowNotice as { poolId: string; name: string; left: number };
      await notifyLowPool({ id: notice.poolId, name: notice.name, left: notice.left }, now.toISOString().slice(0, 10)).catch(() => undefined);
    }
    return viewOf(row, false);
  } catch (error) {
    // Two calls with the same key at once: the later one meets the first's row and answers it.
    if (isDuplicateKeyError(error)) {
      const raced = await byKey(key);
      if (raced) return viewOf(raced, true);
    }
    throw error;
  }
}

/** The replacements of a sale's deliveries (newest first), for the log and the sale. */
export async function listReplacements(filter: { saleId?: string; fulfilmentId?: string } = {}): Promise<ReplacementView[]> {
  const rows = await getDb()
    .select()
    .from(digitalReplacements)
    .where(and(filter.saleId ? eq(digitalReplacements.saleId, filter.saleId) : undefined, filter.fulfilmentId ? eq(digitalReplacements.fulfilmentId, filter.fulfilmentId) : undefined))
    .orderBy(desc(digitalReplacements.createdAt))
    .limit(200);
  return Promise.all(rows.map((row) => viewOf(row, false)));
}
