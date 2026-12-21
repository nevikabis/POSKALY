import { and, asc, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codes, customers, digitalItems, fulfilmentAttempts, fulfilments, MAX_FULFILMENT_TRIES, type AttemptEvent, type AttemptState } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { DIGITAL_FULFIL, enqueueInTx } from "@/lib/port-shims/jobs";
import { appBaseUrl } from "../app-url";
import { ConflictError, NotFoundError } from "../api/errors";
import { emitEvent } from "@/lib/port-shims/events";
import { sendEmailWithOutcome } from "../email/email";
import { escapeHtml } from "../email/escape-html";
import { newId } from "../ids";
import { queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { getSettingsLean } from "../settings/settings-store";
import { normalizePhoneNumber } from "../sms/phone";
import { sendSms } from "../sms/sms";
import type { SaleRecord } from "../sales/sale-record";
import { tenantHandle } from "../appointments/appointment-messages";
import { notifyDeliveryFailed, notifyHeldForReview, notifyLowPool } from "./digital-alerts";
import { assertDigitalOn, auditDigital, type DigitalActor } from "./digital-actor";
import { markCodeSold, openCode, takeCode } from "./code-pools";

import { DEFAULT_CHANNELS, providerSecretOf } from "./digital-items";
import { regionLineOf } from "@/lib/pg/vocab/digital/regions";
import { deliveryMessage, digitalUnitsOf, heldReceiptLine, linkExpiresAt, maskDestination, newDownloadToken, nextTryAt, providerBody, receiptLineFor, usableChannels } from "./digital-rules";
import { limitHoldReasonsOfSale } from "./daily-limits";
import { holdReasonsOfSale, reviewOn } from "./review-rules";
import { callProvider } from "./provider-call";
import { costSaleLines } from "./digital-costs";

/**
 * CG3 W3-T7 (G9.1, G9.2; F9, DG5, DG7): fulfilment, the delivery of what a sale of a digital product sold.
 *
 * **In the sale's transaction** (`makeFulfilments`, from the sale hook): one `fulfilments` row per unit sold. A *code* is taken
 * there, with a row lock (`takeCode`), and marked sold: two sales at once cannot get the same code, and the receipt (which
 * the sale's own commit prints) can carry it. A *file* gets its token and expiry; a *credit* is recorded and delivered. A
 * delivery that needs the network (an SMS, an email, a provider call) is queued as the job `digital.fulfil`, in the same
 * transaction: a rolled-back sale delivers nothing.
 *
 * **The job** (`runFulfilment`) tries the channels the item switched on and the customer can be reached by; every try is a
 * `fulfilment_attempts` row. A failed try sets the next one from `nextTryAt` (six tries over about a day); after the sixth the
 * delivery is `stopped` and the shop is notified. A delivery with no channel beyond the receipt is `delivered` at once (the
 * receipt carries it), with its own attempt row, so DG5 counts it.
 *
 * NT (D-660): a delivery with a signed link (a file, or a code or credit with the portal channel on) that is delivered queues
 * the notice `digital_delivered` once it committed: WhatsApp and Telegram only, pointing to the link, never carrying a code
 * (this module's own SMS and email deliver the code itself, the code redacted from the log).
 *
 * BT T2 Digital Goods (D-772): a sale the shop's review rule catches (`review-rules.ts`) makes its units `held`: a code is
 * taken (so no other sale gets it) but stays `held`, never sold; the receipt says it waits for the shop's check; no job is
 * queued and no notice goes to the customer. `review-queue.ts` approves (then this module delivers it as any other) or rejects.
 *
 * BT T3 Digital Goods (D-773): before any unit is written, the customer block and the daily limits again (`daily-limits.ts`):
 * online, a sale over them is refused; an offline replay's units are held (`daily_limit`, `blocked`) with the T2 reasons. Each
 * unit keeps the sale's business day (`sold_on`, the limit's day) and where it works (`region_line`, fixed at the sale), which
 * the receipt, the message and the link page print.
 *
 * BT T4 Digital Goods (D-762): each code taken in the sale carries its batch's cost; a code line whose every unit got one of known
 * cost has their average written as its `unit_cost` (`digital-costs.ts`), as a stock line's cost snapshot, before the sale's
 * posting is queued: gross profit and the sale journal read it. A code of unknown cost leaves the line as it was.
 */

const PHONE_FALLBACK_COUNTRY = undefined;

interface CustomerContact {
  id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
}

async function contactOf(executor: Executor, customerId: string | null): Promise<CustomerContact | null> {
  if (!customerId) return null;
  const [row] = await executor.select({ id: customers._id, name: customers.name, phone: customers.phone, email: customers.email }).from(customers).where(eq(customers._id, customerId)).limit(1);
  return row ? { id: row.id, name: row.name, phone: row.phone ?? null, email: row.email ?? null } : null;
}

export async function downloadUrlOf(token: string): Promise<string> {
  const handle = await tenantHandle();
  return `${appBaseUrl()}/${encodeURIComponent(handle ?? "")}/download/${token}`;
}

async function recordAttempt(tx: Executor, input: { fulfilmentId: string; event: AttemptEvent; state: AttemptState; tryNo: number; destination?: string | null; responseCode?: string | null; responseBody?: string | null; requestBody?: string | null; signatureHeader?: string | null; durationMs?: number | null; nextTryAt?: Date | null; now: Date }): Promise<void> {
  await tx.insert(fulfilmentAttempts).values({
    fulfilmentId: input.fulfilmentId,
    event: input.event,
    state: input.state,
    tryNo: input.tryNo,
    destination: input.destination ?? null,
    responseCode: input.responseCode ?? null,
    responseBody: input.responseBody?.slice(0, 2000) ?? null,
    requestBody: input.requestBody?.slice(0, 4000) ?? null,
    signatureHeader: input.signatureHeader ?? null,
    durationMs: input.durationMs ?? null,
    nextTryAt: input.nextTryAt ?? null,
    at: input.now,
  });
}

async function emitDone(tx: Executor, kind: "completed" | "failed", row: { _id: string; saleId: string; productId: string; delivery: string }, now: Date): Promise<void> {
  await emitEvent(tx, { channel: "dashboard", type: kind === "completed" ? "fulfilment.completed" : "fulfilment.failed", id: row._id, data: { saleId: row.saleId, productId: row.productId, delivery: row.delivery }, occurredAt: now });
}

export interface SaleFulfilmentResult {
  created: string[];
  queued: string[];
  /** Delivered in the sale's own transaction (the receipt carries it) with a signed link: their notice follows the commit. */
  delivered: string[];
  lowNotices: Array<{ poolId: string; name: string; left: number }>;
  /** BT T2 (D-772): the units held for review, and the sale they belong to (one notice to the shop after the commit). */
  held: string[];
  heldSale: { id: string; number: string } | null;
}

/** F9 steps 1 to 3 (the part that belongs to the sale's transaction). Idempotent per sale line and unit. */
export async function makeFulfilments(tx: Tx, sale: Pick<SaleRecord, "_id" | "number" | "customerId" | "locationId" | "lines" | "soldAt">, now: Date, options: { offlineReplay?: boolean } = {}): Promise<SaleFulfilmentResult> {
  const result: SaleFulfilmentResult = { created: [], queued: [], delivered: [], lowNotices: [], held: [], heldSale: null };
  const lines = sale.lines.filter((line) => line.kind === "digital" && line.productId);
  if (lines.length === 0) return result;
  // BT T3 (D-773): the block and the limits first (an online sale over them stops here, before anything is written).
  const limits = await limitHoldReasonsOfSale(tx, { _id: sale._id, customerId: sale.customerId ?? null, soldAt: sale.soldAt ?? now, lines: lines.map((line) => ({ productId: line.productId!, kind: line.kind, name: line.name, qty: line.qty })) }, { offlineReplay: Boolean(options.offlineReplay), now });
  const holdReasons = [...new Set([...(await holdReasonsOfSale(tx, sale)), ...limits.reasons])];
  const held = holdReasons.length > 0;
  const regionsOn = await reviewOn();
  if (held) result.heldSale = { id: sale._id, number: sale.number };
  const items = await tx.select().from(digitalItems).where(inArray(digitalItems.productId, [...new Set(lines.map((line) => line.productId!))]));
  const customer = await contactOf(tx, sale.customerId ?? null);
  // BT T4 (D-762): the cost of each code a code line took, in order.
  const lineCosts = new Map<string, Array<number | null>>();
  const costOf = (lineId: string, cost: number | null) => lineCosts.set(lineId, [...(lineCosts.get(lineId) ?? []), cost]);
  for (const line of lines) {
    const item = items.find((entry) => entry.productId === line.productId);
    if (!item) continue; // validateDigitalSale refuses a sale of a product that is not set up; an offline replay lands here.
    const units = digitalUnitsOf(line.qty);
    const regionLine = regionsOn ? regionLineOf(item.region, item.regionNote) : null;
    const channels = usableChannels(item.channels ?? DEFAULT_CHANNELS, customer ? { phone: customer.phone, email: customer.email, hasPortal: true } : null);
    for (let unitNo = 1; unitNo <= units; unitNo += 1) {
      const id = newId();
      // A file always has its link; a code or a credit has one for the customer portal page (DG6) when the portal channel is on.
      const token = item.delivery === "file" || channels.includes("portal") ? newDownloadToken() : null;
      const destination = maskDestination(channels.includes("sms") ? customer?.phone : customer?.email) ?? null;
      const [row] = await tx
        .insert(fulfilments)
        .values({
          _id: id,
          itemId: item._id,
          productId: item.productId,
          productName: line.name,
          saleId: sale._id,
          saleLineId: line._id,
          saleNumber: sale.number,
          unitNo,
          customerId: sale.customerId ?? null,
          locationId: sale.locationId ?? null,
          delivery: item.delivery,
          status: held ? "held" : "pending",
          holdReasons,
          soldOn: limits.day,
          regionLine,
          destination,
          downloadToken: token,
          linkExpiresAt: token ? linkExpiresAt(now, item.linkHours) : null,
          maxDownloads: token && item.delivery === "file" ? item.maxDownloads : null,
          creditAmount: item.delivery === "credit" ? item.creditAmount : null,
          creditUnit: item.delivery === "credit" ? item.creditUnit : null,
          creditExpiresOn: item.delivery === "credit" && item.creditExpiresDays ? new Date(now.getTime() + item.creditExpiresDays * 86_400_000).toISOString().slice(0, 10) : null,
          nextTryAt: held ? null : now,
        })
        .onConflictDoNothing()
        .returning({ id: fulfilments._id });
      if (!row) continue;
      result.created.push(id);
      if (held) {
        // The code is taken now (no other sale gets it, the pool's count stays true) but stays `held`: nobody sees it yet.
        if (item.delivery === "code" && item.poolId) {
          const taken = await takeCode(tx, item.poolId, { fulfilmentId: id, saleId: sale._id, saleLineId: line._id, customerId: sale.customerId ?? null }, now);
          if (taken?.lowNotice) result.lowNotices.push(taken.lowNotice);
          if (taken) costOf(line._id, taken.unitCost);
        }
        await tx.update(fulfilments).set({ receiptLine: heldReceiptLine(line.name) }).where(eq(fulfilments._id, id));
        result.held.push(id);
        continue;
      }
      let receiptCode: string | null = null;
      let needsJob = channels.length > 0 || item.delivery === "provider";
      if (item.delivery === "code" && item.poolId) {
        const taken = await takeCode(tx, item.poolId, { fulfilmentId: id, saleId: sale._id, saleLineId: line._id, customerId: sale.customerId ?? null }, now);
        if (taken) {
          await markCodeSold(tx, taken.codeId, now);
          receiptCode = taken.code;
          if (taken.lowNotice) result.lowNotices.push(taken.lowNotice);
          costOf(line._id, taken.unitCost);
        } else needsJob = true; // the pool is empty: the job waits and tries again when it is refilled.
      }
      const link = token ? await downloadUrlOf(token) : null;
      const receiptLine = receiptLineFor({
        delivery: item.delivery,
        product: line.name,
        code: receiptCode,
        printOnReceipt: item.printOnReceipt,
        sentTo: channels.includes("sms") ? destination : null,
        link: item.delivery === "file" ? link : null,
        until: token ? linkExpiresAt(now, item.linkHours).toISOString().slice(0, 10) : null,
        amount: item.delivery === "credit" && item.creditAmount ? `${item.creditAmount} ${item.creditUnit ?? ""}`.trim() : null,
      });
      const done = !needsJob && (item.delivery !== "code" || receiptCode !== null);
      await tx.update(fulfilments).set({ receiptLine, ...(done ? { status: "delivered", deliveredAt: now, tries: 1, nextTryAt: null } : {}) }).where(eq(fulfilments._id, id));
      if (done) {
        await recordAttempt(tx, { fulfilmentId: id, event: item.delivery === "code" ? "code.sent" : item.delivery === "file" ? "link.sent" : "credit.added", state: "delivered", tryNo: 1, destination: "Receipt", responseCode: "ok", now });
        await emitDone(tx, "completed", { _id: id, saleId: sale._id, productId: item.productId, delivery: item.delivery }, now);
        if (token && sale.customerId) result.delivered.push(id);
      } else {
        await enqueueInTx(tx, DIGITAL_FULFIL, { v: 1, fulfilmentId: id }, { singletonKey: `digital-fulfil:${id}:0` });
        result.queued.push(id);
      }
    }
  }
  // BT T4 (D-762): a code line costed by its codes (every unit, every cost known) carries their average, as a stock line does.
  const costed = await costSaleLines(tx, lines.filter((line) => lineCosts.has(line._id)).map((line) => ({ _id: line._id, qty: digitalUnitsOf(line.qty), costs: lineCosts.get(line._id)! })));
  for (const line of lines) {
    const cost = costed.get(line._id);
    if (cost !== undefined) (line as { unitCost?: number }).unitCost = cost;
  }
  return result;
}

export async function afterSaleFulfilment(result: SaleFulfilmentResult, now: Date): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  if (result.heldSale && result.held.length > 0) await notifyHeldForReview({ saleId: result.heldSale.id, saleNumber: result.heldSale.number, units: result.held.length });
  for (const id of result.delivered) await queueModuleNotice({ notice: "digital_delivered", id });
  for (const notice of result.lowNotices) await notifyLowPool({ id: notice.poolId, name: notice.name, left: notice.left }, day);
}

// ── The job ─────────────────────────────────────────────────────────────────────────────────────────────────────

interface Step {
  event: AttemptEvent;
  state: AttemptState;
  destination: string | null;
  responseCode: string | null;
  responseBody?: string | null;
  requestBody?: string | null;
  signatureHeader?: string | null;
  durationMs?: number | null;
  via?: string;
}

async function sendOnChannels(f: typeof fulfilments.$inferSelect, channels: Array<"sms" | "email" | "portal">, code: string | null, customer: CustomerContact | null): Promise<Step[]> {
  const settings = await getSettingsLean();
  const shop = settings.general?.storeName?.trim() || "Your shop";
  const kind = f.delivery === "code" ? ("code" as const) : f.delivery === "file" ? ("file" as const) : ("credit" as const);
  const link = f.downloadToken ? await downloadUrlOf(f.downloadToken) : undefined;
  const body = deliveryMessage(kind, { shop, product: f.productName, ...(code ? { code } : {}), ...(link ? { link } : {}), until: f.linkExpiresAt?.toISOString().slice(0, 10) ?? "", amount: f.creditAmount ? `${f.creditAmount} ${f.creditUnit ?? ""}`.trim() : "", region: f.regionLine });
  const event: AttemptEvent = kind === "code" ? "code.sent" : kind === "file" ? "link.sent" : "credit.added";
  const steps: Step[] = [];
  for (const channel of channels) {
    if (channel === "portal") {
      steps.push({ event, state: "delivered", destination: "Customer portal", responseCode: "ok", via: "portal" });
      continue;
    }
    if (channel === "sms" && customer?.phone) {
      const to = normalizePhoneNumber(customer.phone, { defaultCountry: (settings as { sms?: { defaultCountry?: unknown } }).sms?.defaultCountry ?? PHONE_FALLBACK_COUNTRY });
      if (!to) {
        steps.push({ event, state: "failed", destination: maskDestination(customer.phone), responseCode: "bad_number" });
        continue;
      }
      const started = Date.now();
      const result = await sendSms({ to, body, category: "digital", dedupeKey: `digital:${f._id}:sms:${f.tries + 1}`, ...(code ? { redactBodyAs: `Code for ${f.productName}` } : {}) });
      steps.push({ event, state: result.status === "failed" ? "failed" : "delivered", destination: maskDestination(customer.phone), responseCode: result.status, responseBody: result.error ?? null, durationMs: Date.now() - started, via: "sms" });
    }
    if (channel === "email" && customer?.email) {
      const started = Date.now();
      const result = await sendEmailWithOutcome({ to: customer.email.toLowerCase(), subject: `${shop}: ${f.productName}`, html: `<p>${escapeHtml(body)}</p>`, text: body, category: "digital", settings, dedupeKey: `digital:${f._id}:email:${f.tries + 1}` });
      steps.push({ event, state: result.sent ? "delivered" : "failed", destination: maskDestination(customer.email), responseCode: result.sent ? "sent" : "not_sent", responseBody: result.error ?? null, durationMs: Date.now() - started, via: "email" });
    }
  }
  return steps;
}

export interface RunResult {
  state: "delivered" | "retrying" | "stopped" | "skipped" | "nothing";
}

/**
 * F9 steps 3 to 6 for one fulfilment. Safe to run twice: a delivery that is not pending or retrying, or whose next try is
 * not yet due (`respectSchedule`), is left alone. The network calls happen outside any transaction; the result is written in one.
 */
export async function runFulfilment(fulfilmentId: string, options: { now?: Date; force?: boolean } = {}): Promise<RunResult> {
  const now = options.now ?? new Date();
  const db = getDb();
  const [f] = await db.select().from(fulfilments).where(eq(fulfilments._id, fulfilmentId)).limit(1);
  if (!f || f.revokedAt || f.revokeState !== "none") return { state: "nothing" };
  // A `held` unit (BT T2, D-772) waits for its approval and a `rejected` one is never sent: neither is pending or retrying.
  if (f.status !== "pending" && f.status !== "retrying") return { state: "nothing" };
  if (!options.force && f.nextTryAt && f.nextTryAt.getTime() > now.getTime()) return { state: "nothing" };
  const [item] = await db.select().from(digitalItems).where(eq(digitalItems._id, f.itemId)).limit(1);
  const customer = await contactOf(db, f.customerId);
  const channels = item ? usableChannels(item.channels ?? DEFAULT_CHANNELS, customer ? { phone: customer.phone, email: customer.email, hasPortal: true } : null) : [];
  const tryNo = f.tries + 1;
  let steps: Step[] = [];
  let code: string | null = null;
  let lowNotice: { poolId: string; name: string; left: number } | null = null;
  let failure: string | null = null;

  if (!item) failure = "This product has no delivery set up";
  else if (f.delivery === "code") {
    // The code was taken with the sale; an empty pool leaves it for now.
    const [held] = await db.select().from(codes).where(eq(codes.fulfilmentId, f._id)).limit(1);
    if (held) {
      code = openCode(held);
    } else if (item.poolId) {
      const taken = await withTransaction("digital.fulfil.take", async (tx) => {
        const got = await takeCode(tx, item.poolId!, { fulfilmentId: f._id, saleId: f.saleId, saleLineId: f.saleLineId, customerId: f.customerId }, now);
        if (got) await markCodeSold(tx, got.codeId, now);
        return got;
      });
      if (taken) {
        code = taken.code;
        lowNotice = taken.lowNotice;
      } else failure = "No codes left in the pool";
    } else failure = "The product has no pool";
  }

  if (!failure && f.delivery === "provider") {
    const endpoint = item ? await providerSecretOf(item._id, db) : null;
    if (!endpoint) failure = "The provider address is not set up";
    else {
      const body = providerBody({ action: "create", fulfilmentId: f._id, saleNumber: f.saleNumber, productId: f.productId, productName: f.productName, unitNo: f.unitNo, customer: customer ? { id: customer.id, name: customer.name, phone: customer.phone, email: customer.email } : null });
      const answer = await callProvider(endpoint, body, f._id, now);
      steps.push({ event: "provision.create", state: answer.ok ? "delivered" : "failed", destination: endpoint.url, responseCode: answer.response, responseBody: answer.body, requestBody: body, signatureHeader: answer.signature.replace(/v1=[0-9a-f]+/, "v1=…"), durationMs: answer.durationMs });
      if (!answer.ok) failure = `Provider answered ${answer.response}`;
    }
  }

  if (!failure && f.delivery !== "provider") {
    if (channels.length > 0) {
      const sent = await sendOnChannels(f, channels, code, customer);
      steps = steps.concat(sent);
      if (sent.length > 0 && sent.every((step) => step.state === "failed")) failure = "No channel could reach the customer";
    } else {
      steps.push({ event: f.delivery === "code" ? "code.sent" : f.delivery === "file" ? "link.sent" : "credit.added", state: "delivered", destination: "Receipt", responseCode: "ok" });
    }
  }

  const delivered = !failure;
  const next = delivered ? null : nextTryAt(tryNo, now);
  const stopped = !delivered && tryNo >= MAX_FULFILMENT_TRIES;
  await withTransaction("digital.fulfil.record", async (tx) => {
    for (const step of steps) await recordAttempt(tx, { fulfilmentId: f._id, tryNo, now, ...step, state: step.state === "failed" && !stopped ? "retrying" : step.state === "failed" ? "stopped" : step.state });
    if (failure && steps.length === 0) await recordAttempt(tx, { fulfilmentId: f._id, event: f.delivery === "provider" ? "provision.create" : f.delivery === "file" ? "link.sent" : f.delivery === "credit" ? "credit.added" : "code.sent", state: stopped ? "stopped" : "retrying", tryNo, destination: f.destination, responseCode: "error", responseBody: failure, nextTryAt: next, now });
    await tx
      .update(fulfilments)
      .set({
        tries: tryNo,
        status: delivered ? "delivered" : stopped ? "stopped" : "retrying",
        nextTryAt: next,
        lastError: failure?.slice(0, 300) ?? null,
        deliveredAt: delivered ? now : null,
        deliveredVia: delivered ? steps.filter((step) => step.state === "delivered" && step.via).map((step) => step.via!) : f.deliveredVia,
        updatedAt: now,
      })
      .where(eq(fulfilments._id, f._id));
    if (delivered || stopped) await emitDone(tx, delivered ? "completed" : "failed", f, now);
  });
  if (lowNotice) await notifyLowPool({ id: lowNotice.poolId, name: lowNotice.name, left: lowNotice.left }, now.toISOString().slice(0, 10));
  if (stopped) await notifyDeliveryFailed({ fulfilmentId: f._id, product: f.productName, saleNumber: f.saleNumber });
  if (delivered && f.downloadToken && f.customerId) await queueModuleNotice({ notice: "digital_delivered", id: f._id });
  return { state: delivered ? "delivered" : stopped ? "stopped" : "retrying" };
}

/** The sweep (every five minutes): runs every delivery whose next try has come. */
export async function runDueFulfilments(now: Date = new Date(), limit = 100): Promise<{ ran: number }> {
  const due = await getDb()
    .select({ id: fulfilments._id })
    .from(fulfilments)
    .where(and(inArray(fulfilments.status, ["pending", "retrying"]), isNull(fulfilments.revokedAt), or(isNull(fulfilments.nextTryAt), lte(fulfilments.nextTryAt, now))))
    .orderBy(asc(fulfilments.nextTryAt))
    .limit(limit);
  let ran = 0;
  for (const row of due) {
    await runFulfilment(row.id, { now }).catch((error) => console.error("[digital] a delivery failed to run", row.id, error));
    ran += 1;
  }
  return { ran };
}

/** DG5 "Resend": starts the delivery again (a fresh set of six tries) with the same code or link. Needs `digital.fulfil`. */
export async function resendFulfilment(fulfilmentId: string, actor: DigitalActor, now: Date = new Date()): Promise<void> {
  await assertDigitalOn();
  await withTransaction("digital.fulfil.resend", async (tx) => {
    const [f] = await tx.select().from(fulfilments).where(eq(fulfilments._id, fulfilmentId)).limit(1).for("update");
    if (!f) throw new NotFoundError("Delivery");
    if (f.revokedAt || f.revokeState !== "none") throw new ConflictError("This purchase was refunded, so it cannot be sent again", { digitalRefusal: "revoked" });
    // BT T2 (D-772): a held unit is released by its approval, never by Resend; a rejected one is never sent.
    if (f.status === "held") throw new ConflictError("This order waits for review: approve it to send it", { digitalRefusal: "held" });
    if (f.status === "rejected") throw new ConflictError("This order was rejected in review, so it cannot be sent", { digitalRefusal: "rejected" });
    await tx.update(fulfilments).set({ status: "pending", tries: 0, nextTryAt: now, lastError: null, updatedAt: now }).where(eq(fulfilments._id, f._id));
    await auditDigital(actor, "UPDATE", "fulfilment", f._id, f.productName, `Resent ${f.productName} for ${f.saleNumber}`, { tx });
    await enqueueInTx(tx, DIGITAL_FULFIL, { v: 1, fulfilmentId: f._id }, { singletonKey: `digital-fulfil:${f._id}:r${now.getTime()}` });
  });
}



