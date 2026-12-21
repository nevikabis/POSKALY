import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { jobLines, products, serviceJobs, sales, type JobSignatureJson } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

import { ConflictError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { emitEvents } from "@/lib/port-shims/events";
import { queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { quantizeToCurrency } from "@/lib/intl/money";
import { applyCustomerAdvance } from "@/lib/receivables/customer-receipts";
import { ALL_PERMISSIONS } from "@/config/permissions.config";
import { createSale, type CreateSaleLineInput } from "@/lib/sales/create-sale";
import { maySellNegative, saleActorOf, type JobActor } from "./job-actor";
import { recordJobEvent } from "./job-events";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { readJobSettings } from "./job-settings";
import { lockJob } from "./job-store";
import { openCoveredClaim, readJobCardFor, type JobCardView, type JobHandoverTender } from "./job-read";
import { syncJobHolds, releaseJobHolds } from "./job-stock";
import { needsRevisedQuote } from "./job-rules";
// BT L Laundry (D-780): a laundry job's garments must be ready (QC passed) to go, and leave with the hand over.
import { assertGarmentsHandOver, deliverRestInTx } from "@/lib/laundry/garments/garment-handover";

/**
 * CG3 W3-T5 (G8.5; F8.7; SV19): hand over. One sale is made from the job's lines, the deposit already paid is applied to it as
 * the customer's advance (the way a restaurant booking's deposit is), the parts leave stock once through the sale (the single
 * stock writer) after the job's holds are let go, and the warranty and signature are stored. When nothing is left to pay the job
 * is Collected and `job.completed` goes out; when something is, the sale stays on the customer's account and the job stays
 * Ready until it is paid (`settleJob`, called when the person comes back from taking the payment, and by the next hand over
 * retry). Accounting follows the sale's own path (the sale and the advance's application post after their commits).
 *
 * Idempotent: the sale's request key is `job_<id>`, so a retry finds the sale and attaches it, never making a second.
 */

export interface HandoverInput {
  warrantyDays?: number | null;
  coveredByWarranty?: boolean;
  payment?: { kind: JobHandoverTender; amount: number; reference?: string };
  signature?: JobSignatureJson | null;
  note?: string | null;
}

export interface HandoverResult {
  job: JobCardView;
  sale: { id: string; number: string; total: number; due: number } | null;
  /** True when nothing is left to pay and the job is Collected. */
  collected: boolean;
  replayed: boolean;
}

function saleLinesOf(lines: Array<{ kind: "part" | "labour"; productId: string | null; variantId: string | null; label: string; qty: number; unitPrice: number }>, labourProductId: string, covered: boolean): CreateSaleLineInput[] {
  const out: CreateSaleLineInput[] = [];
  for (const line of lines) {
    if (line.productId) {
      out.push({ productId: line.productId, variantId: line.variantId, qty: line.qty, price: covered ? 0 : line.unitPrice });
    } else {
      // Free labour: one line of the "Repair labour" service product at its total (BT port: Posify has no custom lines).
      const total = Math.round(line.qty * line.unitPrice * 10_000) / 10_000;
      if (covered || total > 0) out.push({ productId: labourProductId, qty: 1, price: covered ? 0 : total, note: line.label });
    }
  }
  return out;
}

export async function handOverJob(id: string, input: HandoverInput, actor: JobActor, now: Date = new Date()): Promise<HandoverResult> {
  const settings = await readJobSettings();
  const view = await readJobCardFor(id, actor.scope);
  if (view.stage === "collected") return { job: view, sale: view.handoverSale, collected: true, replayed: true };
  if (view.stage !== "ready") throw new ConflictError(`Job ${view.number} is ${view.stage.replace("_", " ")}: mark it ready before it is handed over`, { stage: view.stage });
  const claim = input.coveredByWarranty && view.warrantyClaimId
    ? await openCoveredClaim(getDb(), view.warrantyClaimId) : null;
  if (!view.handoverSale && input.coveredByWarranty && !claim) throw new ValidationError("This job has no open claim covered by warranty");
  if (!claim && view.outcome !== "not_repaired" && needsRevisedQuote(view.approvedTotal, view.totals.total)) throw new ConflictError("The lines now cost more than the customer approved: send a revised quote first", { approved: view.approvedTotal, total: view.totals.total });
  if (settings.askSignature && !input.signature?.png) throw new ValidationError({ signature: ["Ask the customer to sign: I received my item"] });
  // BT L Laundry (D-780): refused while a garment still here is not ready or has not passed QC (nothing when the feature is off).
  await assertGarmentsHandOver(view.id);
  // Once the sale is attached its parts have left (the holds with them): a retry finds that sale and checks no stock.
  const short = view.handoverSale ? undefined : view.lines.find((line) => line.kind === "part" && line.stock === "short");
  if (short && view.outcome !== "not_repaired" && !maySellNegative(actor)) throw new ConflictError(`Not enough ${short.label} at this branch`, { lineId: short.id });

  const warrantyDays = input.warrantyDays ?? settings.defaultWarrantyDays;
  if (!Number.isInteger(warrantyDays) || warrantyDays < 0 || warrantyDays > 3650) throw new ValidationError({ warrantyDays: ["Days from 0 to 3650"] });

  // One sale from the lines, unless a retry finds it already attached.
  let sale: { id: string; number: string; total: number; due: number; currency: string; dueKind: string | null } | null = null;
  let replayed = false;
  if (view.handoverSale) {
    const [row] = await getDb().select({ id: sales._id, number: sales.number, total: sales.total, due: sales.due, dueKind: sales.dueKind }).from(sales).where(eq(sales._id, view.handoverSale.id)).limit(1);
    const currency = ((await getSettingsLean()).general as { defaultCurrency?: string } | undefined)?.defaultCurrency ?? "ETB";
    sale = row ? { ...row, currency } : null;
    replayed = true;
  } else {
    const lines = await getDb().select().from(jobLines).where(eq(jobLines.jobId, view.id));
    const saleLines = saleLinesOf(lines, lines.some((line) => !line.productId) ? await labourProductId() : "", Boolean(claim));
    if (saleLines.length > 0) {
      // The holds are let go first, so the sale can sell what the job held; a refusal holds them again.
      await withTransaction("service-job.handover.release", (tx) => releaseJobHolds(tx, view.id));
      try {
        const made = await createSale(
          {
            channel: "backoffice",
            locationId: view.locationId,
            customerId: view.customer.id,
            salespersonId: view.technician?.id ?? null,
            lines: saleLines,
            tenders: !claim && input.payment ? [input.payment] : [],
            onCredit: !claim && !input.payment && view.deposit.amount < view.totals.total,
            note: claim ? `Job ${view.number}, warranty claim ${claim.number}` : `Job ${view.number}`,
            clientRequestId: `job_${view.id}`,
          },
          saleActorOf(actor),
          {
            trustedPrices: new Map(saleLines.map((line, index) => [index, Number(line.price ?? 0)])),
            jobAdvance: !claim && view.deposit.receiptId ? view.deposit.amount : 0,
            warrantyJob: Boolean(claim),
            beforeWrite: claim ? async (tx) => {
              if (!(await openCoveredClaim(tx, claim.id))) throw new ConflictError("The warranty claim is no longer open");
            } : undefined,
          },
        );
        sale = { id: String(made.sale._id), number: made.sale.number, total: made.sale.total, due: made.sale.due, currency: made.sale.currency, dueKind: made.sale.dueKind ?? null };
        replayed = made.replayed;
      } catch (error) {
        await withTransaction("service-job.handover.rehold", (tx) => syncJobHolds(tx, view.id)).catch(() => undefined);
        throw error;
      }
    }
  }

  let collected = false;
  let collectedNow = false;
  // The advance pays what the sale left owed (at most the deposit); the key makes a retry apply it once. BT port wave 4:
  // Posify applies a receipt's advance in its own transaction (applyCustomerAdvance, which posts it), so it runs first and
  // the sale's due is read again after it.
  if (sale && sale.due > 0 && sale.dueKind === "credit") {
    const [held] = await getDb().select({ receiptId: serviceJobs.depositReceiptId, amount: serviceJobs.depositAmount }).from(serviceJobs).where(eq(serviceJobs._id, view.id)).limit(1);
    if (held?.receiptId && held.amount > 0) {
      const amount = quantizeToCurrency(Math.min(sale.due, held.amount), sale.currency);
      if (amount > 0) {
        const receiptActor = { userId: actor.operator.id, name: actor.operator.name, scope: actor.scope, permissions: actor.operator.isOwner ? [...ALL_PERMISSIONS] : actor.operator.permissions, audit: actor.audit };
        await applyCustomerAdvance(held.receiptId, { allocations: [{ saleId: sale.id, amount }] }, receiptActor, `job-deposit:${view.id}`);
        const [fresh] = await getDb().select({ due: sales.due }).from(sales).where(eq(sales._id, sale.id)).limit(1);
        if (fresh) sale = { ...sale, due: fresh.due };
      }
    }
  }
  await withTransaction("service-job.handover", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (job.stage === "collected") {
      collected = true;
      return;
    }
    const due = sale?.due ?? 0;
    const patch: Partial<typeof serviceJobs.$inferInsert> = {
      balanceSaleId: sale?.id ?? job.balanceSaleId ?? null,
      handedOverAt: job.handedOverAt ?? now,
      handoverWarrantyDays: warrantyDays,
      handoverSignature: input.signature ?? job.handoverSignature ?? null,
      handoverNote: input.note?.trim().slice(0, 1000) || null,
    };
    if (due <= 0) {
      patch.stage = "collected";
      patch.collectedAt = now;
      patch.stageChangedAt = now;
      collected = true;
      collectedNow = true;
    }
    await tx.update(serviceJobs).set(patch).where(eq(serviceJobs._id, job._id));
    // BT L Laundry (D-780): the garments still here leave as the final delivery (none: nothing written).
    await deliverRestInTx(tx, job._id, actor, { signature: input.signature ?? null, note: input.note ?? null, now });
    await recordJobEvent(tx, job._id, "handover", sale ? `Handed over by ${actor.operator.name}; sale ${sale.number}${due > 0 ? `, ${due} still to pay` : ""}` : `Handed over by ${actor.operator.name}`, actor, { stage: due <= 0 ? "collected" : undefined, at: now, meta: { saleId: sale?.id ?? null, warrantyClaimId: claim?.id ?? null } });
    if (collected) {
      await emitEvents(tx, [{ channel: "dashboard", type: "job.completed", id: job._id, data: { number: job.number, customerId: job.customerId, saleId: sale?.id ?? null, total: sale?.total ?? 0 }, occurredAt: now }]);
    }
    await audit(actor.audit, { action: "UPDATE", resource: "serviceJob" as never, resourceId: job._id, resourceName: job.number, changes: { after: { handedOver: true, sale: sale?.number ?? null, collected } } as never }, { tx });
  });
  // NT (D-660): the thank-you once the job is collected and the hand-over committed (best effort).
  if (collectedNow) await queueModuleNotice({ notice: "job_collected", id: view.id });
  const job = await readJobCardFor(id, actor.scope);
  return { job, sale: job.handoverSale, collected: job.stage === "collected", replayed };
}

/**
 * Collect a handed-over job once its sale has nothing left to pay (the customer paid at the till or in the receipts). Safe to
 * call again; nothing happens while something is owed.
 */
export async function settleJob(id: string, actor: JobActor, now: Date = new Date()): Promise<JobCardView> {
  const collectedId = await withTransaction("service-job.settle", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (job.stage !== "ready" || !job.balanceSaleId) return null;
    const [sale] = await tx.select({ due: sales.due, status: sales.status }).from(sales).where(eq(sales._id, job.balanceSaleId)).limit(1);
    if (!sale || sale.status === "voided" || sale.status === "returned" || sale.due > 0) return null;
    await tx.update(serviceJobs).set({ stage: "collected", collectedAt: now, stageChangedAt: now }).where(eq(serviceJobs._id, job._id));
    await recordJobEvent(tx, job._id, "stage", "Paid and collected", actor, { stage: "collected", at: now });
    await emitEvents(tx, [{ channel: "dashboard", type: "job.completed", id: job._id, data: { number: job.number, customerId: job.customerId, saleId: job.balanceSaleId, total: job.price }, occurredAt: now }]);
    return job._id;
  });
  if (collectedId) await queueModuleNotice({ notice: "job_collected", id: collectedId });
  return readJobCardFor(id, actor.scope);
}

/** BT port wave 4: free labour is sold as a system service product (no stock), made the first time it is needed. */
const LABOUR_SKU = "JOB-LABOUR";

async function labourProductId(): Promise<string> {
  const db = getDb();
  const [found] = await db.select({ id: products._id }).from(products).where(eq(products.sku, LABOUR_SKU)).limit(1);
  if (found) return found.id;
  await db.insert(products).values({ name: "Repair labour", sku: LABOUR_SKU, price: 0, kind: "service", status: "active" }).onConflictDoNothing();
  const [made] = await db.select({ id: products._id }).from(products).where(eq(products.sku, LABOUR_SKU)).limit(1);
  if (!made) throw new Error("Could not make the Repair labour product");
  return made.id;
}
