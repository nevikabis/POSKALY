import { and, asc, desc, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codes, customers, digitalItems, fulfilmentAttempts, fulfilments, MAX_FULFILMENT_TRIES } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { DIGITAL_FULFIL, enqueueInTx } from "@/lib/port-shims/jobs";
import { NotFoundError } from "../api/errors";
import { newId } from "../ids";
import { queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { revokeCode } from "./code-pools";
import { providerSecretOf } from "./digital-items";
import { nextTryAt, providerBody } from "./digital-rules";
import { callProvider } from "./provider-call";
import { notifyDeliveryFailed } from "./digital-alerts";

/**
 * CG3 W3-T7 (G9.3; F10, DG5): a refund revokes.
 *
 * A return of a digital line (the hook in `sale-hooks.ts`, `onReturn`) or a void of the sale revokes the units it takes back,
 * newest first, inside the return's own transaction:
 *
 * - **code** -> `revoked`, never reused (`codes.status`), its attempt row `code.revoke`;
 * - **file** -> the link is dead at once (`revoked_at` set; the download page answers "This purchase was refunded");
 * - **credit** -> reversed (`credit.revoke`);
 * - **provider** -> a `revoke` call to the same address when the endpoint has "Undo on refund", queued as a job and retried
 *   like a delivery (six tries); the delivery shows revoked at once and `revoke_state` says whether the provider has been told.
 *
 * Each revocation is its own row in the log (never an edit of the delivery's). Revoking twice does nothing.
 *
 * BT T2 Digital Goods (D-772): a unit still `held` for review leaves the queue (`skipped`, its held code revoked as any held
 * code); a `rejected` one keeps its status (its code already went back to the pool, nothing else to undo).
 *
 * NT (D-660): after the return's or the void's commit, the customer is told (`digital_revoked`, `queueRevokedNotices`): one
 * notice for each sale line it took back, however many units, and only for a sale with a customer.
 */

export interface RevokeRequest {
  saleId: string;
  /** Revoke only these sale lines (a return); omitted: every unit of the sale (a void). */
  lines?: Array<{ saleLineId: string; qty: number }>;
}

export async function revokeFulfilments(tx: Tx, request: RevokeRequest, now: Date): Promise<{ revoked: string[] }> {
  const rows = await tx
    .select()
    .from(fulfilments)
    .where(and(eq(fulfilments.saleId, request.saleId), isNull(fulfilments.revokedAt), request.lines ? inArray(fulfilments.saleLineId, request.lines.map((line) => line.saleLineId)) : undefined))
    .orderBy(desc(fulfilments.unitNo))
    .for("update");
  const left = new Map((request.lines ?? []).map((line) => [line.saleLineId, Math.max(0, Math.floor(line.qty))]));
  const revoked: string[] = [];
  for (const f of rows) {
    if (request.lines) {
      const remaining = left.get(f.saleLineId) ?? 0;
      if (remaining <= 0) continue;
      left.set(f.saleLineId, remaining - 1);
    }
    const [item] = await tx.select().from(digitalItems).where(eq(digitalItems._id, f.itemId)).limit(1);
    let pending = false;
    if (f.delivery === "code") {
      const [held] = await tx.select({ id: codes._id }).from(codes).where(eq(codes.fulfilmentId, f._id)).limit(1);
      if (held) await revokeCode(tx, held.id, now);
    }
    if (f.delivery === "provider") {
      const endpoint = item ? await providerSecretOf(item._id, tx) : null;
      pending = Boolean(endpoint?.undoOnRefund) && f.status === "delivered";
    }
    await tx.update(fulfilments).set({ revokedAt: now, revokeState: pending ? "pending" : "done", revokeTries: 0, nextTryAt: pending ? now : null, ...(f.status === "pending" || f.status === "retrying" || f.status === "held" ? { status: "skipped" as const } : {}), updatedAt: now }).where(eq(fulfilments._id, f._id));
    await tx.insert(fulfilmentAttempts).values({
      _id: newId(),
      fulfilmentId: f._id,
      event: f.delivery === "code" ? "code.revoke" : f.delivery === "file" ? "link.revoke" : f.delivery === "credit" ? "credit.revoke" : "provision.revoke",
      state: pending ? "pending" : "delivered",
      tryNo: 1,
      destination: f.delivery === "provider" ? "Provider" : "Revoked",
      responseCode: pending ? null : "ok",
      at: now,
    });
    if (pending) await enqueueInTx(tx, DIGITAL_FULFIL, { v: 1, fulfilmentId: f._id, revoke: true }, { singletonKey: `digital-revoke:${f._id}:0` });
    revoked.push(f._id);
  }
  return { revoked };
}

/** NT (D-660): queues one `digital_revoked` notice per sale line of the units revoked (the first unit names it). Never throws. */
export async function queueRevokedNotices(fulfilmentIds: readonly string[]): Promise<number> {
  if (fulfilmentIds.length === 0) return 0;
  try {
    const rows = await getDb().select({ id: fulfilments._id, saleLineId: fulfilments.saleLineId, customerId: fulfilments.customerId }).from(fulfilments).where(inArray(fulfilments._id, [...fulfilmentIds]));
    const firstOfLine = new Map<string, string>();
    for (const row of rows.sort((a, b) => a.id.localeCompare(b.id))) if (row.customerId && !firstOfLine.has(row.saleLineId)) firstOfLine.set(row.saleLineId, row.id);
    let queued = 0;
    for (const id of firstOfLine.values()) if (await queueModuleNotice({ notice: "digital_revoked", id })) queued += 1;
    return queued;
  } catch (error) {
    console.error("[digital] the revoked notices could not be queued", error);
    return 0;
  }
}

/** The provider's `revoke` call for one fulfilment (the job, or the sweep when a try is due again). */
export async function runRevocation(fulfilmentId: string, now: Date = new Date()): Promise<{ state: "done" | "retrying" | "failed" | "nothing" }> {
  const db = getDb();
  const [f] = await db.select().from(fulfilments).where(eq(fulfilments._id, fulfilmentId)).limit(1);
  if (!f) throw new NotFoundError("Delivery");
  if (f.revokeState !== "pending") return { state: "nothing" };
  const endpoint = await db.select().from(digitalItems).where(eq(digitalItems._id, f.itemId)).limit(1).then(([item]) => (item ? providerSecretOf(item._id, db) : null));
  const tryNo = f.revokeTries + 1;
  let ok = false;
  let response = "no_endpoint";
  let responseBody: string | null = null;
  let body: string | null = null;
  let durationMs: number | null = null;
  let signature: string | null = null;
  if (endpoint) {
    const [customer] = f.customerId ? await db.select().from(customers).where(eq(customers._id, f.customerId)).limit(1) : [];
    body = providerBody({ action: "revoke", fulfilmentId: f._id, saleNumber: f.saleNumber, productId: f.productId, productName: f.productName, unitNo: f.unitNo, customer: customer ? { id: customer._id, name: customer.name, phone: customer.phone ?? null, email: customer.email ?? null } : null });
    const answer = await callProvider(endpoint, body, `${f._id}:revoke`, now);
    ok = answer.ok;
    response = answer.response;
    responseBody = answer.body;
    durationMs = answer.durationMs;
    signature = answer.signature.replace(/v1=[0-9a-f]+/, "v1=…");
  }
  const stopped = !ok && tryNo >= MAX_FULFILMENT_TRIES;
  const next = ok || stopped ? null : nextTryAt(tryNo, now);
  await withTransaction("digital.revoke.record", async (tx) => {
    await tx.insert(fulfilmentAttempts).values({ _id: newId(), fulfilmentId: f._id, event: "provision.revoke", state: ok ? "delivered" : stopped ? "stopped" : "retrying", tryNo, destination: endpoint?.url ?? null, responseCode: response, responseBody, requestBody: body, signatureHeader: signature, durationMs, nextTryAt: next, at: now });
    await tx.update(fulfilments).set({ revokeTries: tryNo, revokeState: ok ? "done" : stopped ? "failed" : "pending", nextTryAt: next, updatedAt: now }).where(eq(fulfilments._id, f._id));
  });
  if (stopped) await notifyDeliveryFailed({ fulfilmentId: f._id, product: `${f.productName} (undo)`, saleNumber: f.saleNumber });
  return { state: ok ? "done" : stopped ? "failed" : "retrying" };
}

export async function runDueRevocations(now: Date = new Date(), limit = 50): Promise<{ ran: number }> {
  const due = await getDb()
    .select({ id: fulfilments._id })
    .from(fulfilments)
    .where(and(eq(fulfilments.revokeState, "pending"), or(isNull(fulfilments.nextTryAt), lte(fulfilments.nextTryAt, now))))
    .orderBy(asc(fulfilments.nextTryAt))
    .limit(limit);
  for (const row of due) await runRevocation(row.id, now).catch((error) => console.error("[digital] a revocation failed to run", row.id, error));
  return { ran: due.length };
}

