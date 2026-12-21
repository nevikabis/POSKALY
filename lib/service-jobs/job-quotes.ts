import { and, desc, eq, inArray, lt, or } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { jobAttachments, jobLines, jobQuotes, serviceJobs, type JobQuoteLineJson, type JobSignatureJson, type ServiceJobStage } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { type JobActor, type JobPublicActor, type JobWriter } from "./job-actor";
import { recordJobEvent } from "./job-events";
import { queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { jobLinkUrl, sendJobMessage, tellJobReady, type JobChannel } from "./job-messages";
import { readJobSettings } from "./job-settings";
import { lockJob } from "./job-store";
import { lineTotal, money4, newJobToken, quoteValidUntil, TOKEN_PATTERN, totalsOf, trackerExpired } from "./job-rules";
import { readJobCardFor, type JobCardView } from "./job-read";
import { partStockOf, releaseJobHolds, syncJobHolds } from "./job-stock";

/**
 * CG3 W3-T5 (G8.5 to G8.7; F8.3, F8.4; SV17, SV18, SV21): quotes by link. A quote is a version of the job's lines and total
 * with its own token; sending one replaces the live one ("Replaced"), the job waits for the customer's answer
 * (`awaiting_approval`). The answer comes from the public link (a signature, SV21) or from staff in person or by phone
 * (SV18). Approved: the job goes on (waiting for parts when a part is short, else in progress) and the approved total is kept,
 * so lines added later that raise the total need a revised quote before hand over. Declined: the job goes to Ready marked
 * "Not repaired", its lines become the check fee when one is charged, and the parts it held are let go.
 */

export const QUOTE_STAGES: readonly ServiceJobStage[] = ["received", "diagnosing", "awaiting_approval", "waiting_parts", "in_progress"];

const snapshotOf = (lines: Array<{ kind: "part" | "labour"; label: string; qty: number; unitPrice: number }>): JobQuoteLineJson[] =>
  lines.map((line) => ({ kind: line.kind, label: line.label, qty: line.qty, unitPrice: line.unitPrice, total: lineTotal(line) }));

export interface SendQuoteInput {
  validUntil?: Date | null;
  depositRequired?: number | null;
  note?: string | null;
  channels?: JobChannel[];
}

export interface SentQuote {
  job: JobCardView;
  quoteId: string;
  token: string;
  link: string;
  delivered: JobChannel[];
}

export async function sendQuote(id: string, input: SendQuoteInput, actor: JobActor, now: Date = new Date()): Promise<SentQuote> {
  const settings = await readJobSettings();
  const channels = input.channels ?? [];
  let quoteId = "";
  let token = "";
  let total = 0;
  let validUntil: Date | null = null;
  await withTransaction("service-job.quote.send", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (!QUOTE_STAGES.includes(job.stage)) throw new ConflictError(`Job ${job.number} is ${job.stage}: no quote can be sent`);
    const lines = await tx.select().from(jobLines).where(eq(jobLines.jobId, job._id));
    if (lines.length === 0) throw new ConflictError("Add parts or labour first");
    total = totalsOf(lines).total;
    const deposit = money4(Math.max(0, Number(input.depositRequired ?? 0)));
    if (deposit > total) throw new ValidationError({ depositRequired: ["A deposit cannot be more than the quote"] });
    validUntil = input.validUntil ?? quoteValidUntil(now, settings.quoteValidDays);
    if (validUntil.getTime() <= now.getTime()) throw new ValidationError({ validUntil: ["Choose a date in the future"] });
    // The live one, if any, is replaced by this version.
    const previous = await tx.select({ version: jobQuotes.version, status: jobQuotes.status, id: jobQuotes._id }).from(jobQuotes).where(eq(jobQuotes.jobId, job._id)).orderBy(desc(jobQuotes.version));
    const live = previous.filter((q) => q.status === "draft" || q.status === "sent" || q.status === "viewed");
    if (live.length) await tx.update(jobQuotes).set({ status: "replaced" }).where(inArray(jobQuotes._id, live.map((q) => q.id)));
    token = newJobToken();
    const [row] = await tx
      .insert(jobQuotes)
      .values({
        jobId: job._id,
        version: (previous[0]?.version ?? 0) + 1,
        status: "sent",
        token,
        lines: snapshotOf(lines),
        total,
        validUntil,
        depositRequired: deposit,
        note: input.note?.trim().slice(0, 1000) || null,
        sentAt: now,
        createdBy: actor.operator.id,
      })
      .returning({ id: jobQuotes._id });
    quoteId = row!.id;
    if (job.stage !== "awaiting_approval") await tx.update(serviceJobs).set({ stage: "awaiting_approval", stageChangedAt: now }).where(eq(serviceJobs._id, job._id));
    await recordJobEvent(tx, job._id, "quote_sent", `Quote ${previous.length ? `revised (${(previous[0]?.version ?? 0) + 1})` : "sent"} by ${actor.operator.name}`, actor, { stage: "awaiting_approval", at: now, meta: { total } });
    await audit(actor.audit, { action: "UPDATE", resource: "serviceJob" as never, resourceId: job._id, resourceName: job.number, changes: { after: { quote: total, stage: "awaiting_approval" } } as never }, { tx });
  });
  let delivered: JobChannel[] = [];
  if (channels.length > 0) {
    const outcome = await sendJobMessage({ jobId: id.toLowerCase(), kind: "quote", channels, quoteToken: token, total, validUntil }).catch(() => ({ sent: false, channels: [] as JobChannel[] }));
    delivered = outcome.channels;
    if (delivered.length) await getDb().update(jobQuotes).set({ sentVia: delivered }).where(eq(jobQuotes._id, quoteId));
  }
  // NT (D-660): "WhatsApp" in the dialog: the quote notice on the connected channels the customer agreed to, queued.
  if (channels.includes("whatsapp")) await queueModuleNotice({ notice: "job_quote_sent", id: id.toLowerCase(), ref: quoteId });
  return { job: await readJobCardFor(id, actor.scope), quoteId, token, link: await jobLinkUrl(token), delivered };
}

export interface QuoteAnswerInput {
  answer: "approved" | "declined";
  via: "link" | "in_person" | "phone";
  signature?: JobSignatureJson | null;
  signerName?: string | null;
  /** By phone: who the staff spoke to and when. */
  note?: string | null;
  reason?: "too_expensive" | "will_not_repair" | "other" | null;
  chargeCheckFee?: boolean;
}

/** Applies the answer to the live quote of a locked job, in its transaction. Shared by the staff and the customer's link. */
async function applyAnswer(tx: Tx, jobId: string, quoteId: string, input: QuoteAnswerInput, writer: JobWriter, now: Date): Promise<void> {
  const [job] = await tx.select().from(serviceJobs).where(eq(serviceJobs._id, jobId)).limit(1);
  const [quote] = await tx.select().from(jobQuotes).where(eq(jobQuotes._id, quoteId)).for("update").limit(1);
  if (!job || !quote) throw new NotFoundError("Quote");
  if (quote.status === input.answer) return;
  if (quote.status !== "sent" && quote.status !== "viewed") throw new ConflictError(quote.status === "replaced" ? "This quote was replaced" : `This quote is ${quote.status}`);
  if (job.stage !== "awaiting_approval") throw new ConflictError(`Job ${job.number} is not waiting for an answer`);
  const staff = writer.kind === "member" || writer.kind === "operator";
  const answeredBy = staff ? (writer as JobActor).operator.id : null;
  await tx
    .update(jobQuotes)
    .set({
      status: input.answer,
      answeredAt: now,
      answeredVia: input.via,
      signature: input.signature ?? null,
      signerName: input.signerName?.trim().slice(0, 160) || input.signature?.signerName || null,
      answerNote: input.note?.trim().slice(0, 1000) || null,
      declineReason: input.answer === "declined" ? (input.reason ?? "other") : null,
      answeredBy,
    })
    .where(eq(jobQuotes._id, quote._id));
  if (input.answer === "approved") {
    const parts = await tx.select().from(jobLines).where(and(eq(jobLines.jobId, job._id), eq(jobLines.kind, "part")));
    await syncJobHolds(tx, job._id);
    // A tracked part held for less than it needs: waiting for parts (an item that holds no stock is never short).
    const next: ServiceJobStage = (await anyTrackedShort(tx, job._id, parts)) ? "waiting_parts" : "in_progress";
    await tx.update(serviceJobs).set({ stage: next, stageChangedAt: now, approvedTotal: quote.total, outcome: null }).where(eq(serviceJobs._id, job._id));
    await recordJobEvent(tx, job._id, "quote_answer", `Quote approved (${input.via === "link" ? "online" : input.via === "phone" ? "by phone" : "in person"})`, writer, { stage: next, at: now, meta: { total: quote.total } });
  } else {
    const settings = await readJobSettings(tx);
    await releaseJobHolds(tx, job._id);
    await tx.delete(jobLines).where(eq(jobLines.jobId, job._id));
    let price = 0;
    if (input.chargeCheckFee && settings.checkFee > 0) {
      await tx.insert(jobLines).values({ jobId: job._id, kind: "labour", label: "Check fee", qty: 1, unitPrice: settings.checkFee, position: 0, addedBy: answeredBy });
      price = settings.checkFee;
    }
    await tx.update(serviceJobs).set({ stage: "ready", stageChangedAt: now, outcome: "not_repaired", price, approvedTotal: null }).where(eq(serviceJobs._id, job._id));
    await recordJobEvent(tx, job._id, "quote_answer", `Quote declined${input.reason ? ` (${input.reason.replace(/_/g, " ")})` : ""}`, writer, { stage: "ready", at: now });
  }
  await audit(writer.audit, { action: "UPDATE", resource: "serviceJob" as never, resourceId: job._id, resourceName: job.number, changes: { after: { quote: input.answer, via: input.via } } as never }, { tx });
}

/** Whether a part with a tracked product is held for less than it needs (items that hold no stock never count as short). */
async function anyTrackedShort(tx: Tx, jobId: string, parts: Array<{ productId: string | null; variantId: string | null; qty: number }>): Promise<boolean> {
  const stock = await partStockOf(tx, jobId, parts);
  const need = new Map<string, number>();
  for (const part of parts) {
    if (!part.productId) continue;
    const key = `${part.productId}|${part.variantId ?? ""}`;
    if (stock.untracked.has(key)) continue;
    need.set(key, (need.get(key) ?? 0) + part.qty);
  }
  for (const [key, qty] of need) if ((stock.held.get(key) ?? 0) + 1e-9 < qty) return true;
  return false;
}

/** SV18: staff record an answer given in person (signature) or by phone (who and when). */
export async function recordQuoteAnswer(id: string, input: QuoteAnswerInput, actor: JobActor, now: Date = new Date()): Promise<JobCardView> {
  if (input.via === "link") throw new ValidationError({ via: ["Staff record an answer in person or by phone"] });
  if (input.answer === "approved") {
    if (input.via === "in_person" && !input.signature) throw new ValidationError({ signature: ["Sign here to approve"] });
    if (input.via === "phone" && !String(input.note ?? "").trim()) throw new ValidationError({ note: ["Say who you spoke to and when"] });
  }
  let notify = false;
  await withTransaction("service-job.quote.answer", async (tx) => {
    const job = await lockJob(tx, id, actor);
    const [live] = await tx.select().from(jobQuotes).where(and(eq(jobQuotes.jobId, job._id), inArray(jobQuotes.status, ["sent", "viewed", "approved", "declined"]))).orderBy(desc(jobQuotes.version)).limit(1);
    if (!live) throw new ConflictError("There is no quote waiting for an answer");
    await applyAnswer(tx, job._id, live._id, input, actor, now);
    notify = input.answer === "declined";
  });
  if (notify) await tellJobReady(id);
  return readJobCardFor(id, actor.scope);
}

// ── The customer's link (SV21) ─────────────────────────────────────────────────

export interface PublicQuoteView {
  state: "ok" | "expired" | "replaced" | "not_found";
  shop: { name: string; phone: string | null; email: string | null };
  job: { number: string; item: string | null; serial: string | null; stage: ServiceJobStage; outcome: string | null; collectedAt: Date | null };
  quote: {
    version: number;
    status: string;
    total: number;
    lines: JobQuoteLineJson[];
    depositRequired: number;
    validUntil: Date | null;
    note: string | null;
    answeredAt: Date | null;
    answeredVia: string | null;
    canAnswer: boolean;
    photos: number;
  } | null;
  /** CG3 W3-J2: an approved quote's deposit: the PayMate link while it is still to pay (null: none due, paid, or the shop takes it at the counter), and whether it is paid. */
  deposit: { payUrl: string | null; paid: boolean };
  /** The tracker steps: Received, Approved, In progress, Ready, Collected, with the current one. */
  steps: Array<{ id: string; label: string; state: "done" | "current" | "later" }>;
  /** What the quote says was found. */
  found: string | null;
  /** A newer quote's token, when this one was replaced. */
  newerToken: string | null;
}

const NOT_FOUND: PublicQuoteView = {
  state: "not_found",
  shop: { name: "", phone: null, email: null },
  job: { number: "", item: null, serial: null, stage: "received", outcome: null, collectedAt: null },
  quote: null,
  deposit: { payUrl: null, paid: false },
  steps: [],
  found: null,
  newerToken: null,
};

const TRACK_ORDER: ServiceJobStage[] = ["received", "awaiting_approval", "in_progress", "ready", "collected"];

function stepsOf(stage: ServiceJobStage, approved: boolean): PublicQuoteView["steps"] {
  const position = stage === "diagnosing" ? 0 : stage === "awaiting_approval" ? 1 : stage === "waiting_parts" ? 2 : stage === "cancelled" ? 0 : TRACK_ORDER.indexOf(stage);
  const labels = ["Received", "Approved", "In progress", "Ready", "Collected"];
  return labels.map((label, i) => ({ id: String(i), label, state: i < position || (i === 1 && approved && i <= position) ? "done" : i === position ? "current" : "later" }));
}

/** The tracker's or the quote's link: a quote token opens its quote, the job's track token opens the newest quote. */
async function findByToken(token: string) {
  if (!TOKEN_PATTERN.test(token)) return null;
  const db = getDb();
  const [quote] = await db.select().from(jobQuotes).where(eq(jobQuotes.token, token)).limit(1);
  const [job] = quote
    ? await db.select().from(serviceJobs).where(eq(serviceJobs._id, quote.jobId)).limit(1)
    : await db.select().from(serviceJobs).where(eq(serviceJobs.trackToken, token)).limit(1);
  if (!job) return null;
  const [newest] = await db.select().from(jobQuotes).where(eq(jobQuotes.jobId, job._id)).orderBy(desc(jobQuotes.version)).limit(1);
  return { job, quote: quote ?? newest ?? null, newest: newest ?? null };
}

export async function readPublicQuote(token: string, now: Date = new Date()): Promise<PublicQuoteView> {
  const found = await findByToken(token);
  if (!found) return NOT_FOUND;
  const { job } = found;
  let quote = found.quote;
  const settings = await getSettingsLean();
  const general = (settings.general ?? {}) as { storeName?: string; storePhone?: string; storeEmail?: string };
  const shop = { name: general.storeName?.trim() || "", phone: general.storePhone?.trim() || null, email: general.storeEmail?.trim() || null };
  if (trackerExpired({ stage: job.stage, collectedAt: job.collectedAt ?? null, cancelledAt: job.cancelledAt ?? null }, now)) return { ...NOT_FOUND, state: "expired", shop };
  let state: PublicQuoteView["state"] = "ok";
  if (quote && (quote.status === "sent" || quote.status === "viewed")) {
    if (quote.validUntil && quote.validUntil.getTime() < now.getTime()) {
      await getDb().update(jobQuotes).set({ status: "expired" }).where(eq(jobQuotes._id, quote._id));
      quote = { ...quote, status: "expired" };
    } else if (quote.status === "sent") {
      // First look: "Viewed".
      await getDb().update(jobQuotes).set({ status: "viewed", viewedAt: now }).where(and(eq(jobQuotes._id, quote._id), eq(jobQuotes.status, "sent")));
      quote = { ...quote, status: "viewed", viewedAt: now };
    }
  }
  if (quote?.status === "expired") state = "expired";
  const newerToken = quote && found.newest && found.newest._id !== quote._id && quote.status === "replaced" ? found.newest.token : null;
  if (quote?.status === "replaced") state = "replaced";
  const photos = await getDb().select({ id: jobAttachments._id }).from(jobAttachments).where(and(eq(jobAttachments.jobId, job._id), eq(jobAttachments.tag, "fault")));
  const settingsJob = await readJobSettings();
  const depositPaid = job.depositReceiptId !== null && job.depositReceiptId !== undefined;
  // BT port wave 4: no online pay link for the deposit (posmic online payments are not ported); the desk takes it.
  const depositPayUrl: string | null = null;
  return {
    state,
    deposit: { payUrl: depositPayUrl, paid: depositPaid },
    shop,
    job: { number: job.number, item: job.itemName ?? job.label, serial: job.serial ?? null, stage: job.stage, outcome: job.outcome ?? null, collectedAt: job.collectedAt ?? null },
    quote: quote
      ? {
          version: quote.version,
          status: quote.status,
          total: quote.total,
          lines: quote.lines,
          depositRequired: quote.depositRequired,
          validUntil: quote.validUntil ?? null,
          note: quote.note ?? null,
          answeredAt: quote.answeredAt ?? null,
          answeredVia: quote.answeredVia ?? null,
          canAnswer: settingsJob.onlineApproval && (quote.status === "sent" || quote.status === "viewed") && job.stage === "awaiting_approval",
          photos: photos.length,
        }
      : null,
    steps: stepsOf(job.stage, quote?.status === "approved" || job.approvedTotal !== null),
    found: job.diagnosis ?? job.fault ?? null,
    newerToken,
  };
}

/** The customer answers on the link: a signature and a full name to approve, a reason (optional) to decline. */
export async function answerPublicQuote(token: string, input: Pick<QuoteAnswerInput, "answer" | "signature" | "signerName" | "reason">, now: Date = new Date()): Promise<PublicQuoteView> {
  const found = await findByToken(token);
  if (!found || !found.quote) throw new NotFoundError("Quote");
  const settings = await readJobSettings();
  if (!settings.onlineApproval) throw new ConflictError("This shop takes quote answers in person or by phone");
  if (input.answer === "approved") {
    if (!input.signature?.png) throw new ValidationError({ signature: ["Sign here to approve"] });
    if (!String(input.signerName ?? "").trim()) throw new ValidationError({ signerName: ["Type your full name"] });
  }
  const writer: JobPublicActor = { kind: "customer", name: String(input.signerName ?? "").trim() || "Customer", audit: createSystemAuditContext() };
  await withTransaction("service-job.quote.public-answer", async (tx) => {
    const [job] = await tx.select().from(serviceJobs).where(eq(serviceJobs._id, found.job._id)).for("update").limit(1);
    if (!job) throw new NotFoundError("Quote");
    const [quote] = await tx.select().from(jobQuotes).where(eq(jobQuotes.token, found.quote!.token)).limit(1);
    if (!quote) throw new NotFoundError("Quote");
    if ((quote.status === "sent" || quote.status === "viewed") && quote.validUntil && quote.validUntil.getTime() < now.getTime()) throw new ConflictError("This quote has expired");
    await applyAnswer(tx, job._id, quote._id, { ...input, via: "link" }, writer, now);
  });
  if (input.answer === "declined") await tellJobReady(found.job._id);
  return readPublicQuote(token, now);
}

/** Expire quotes past their valid-until date (a daily sweep, per tenant). */
export async function expireQuotes(now: Date = new Date()): Promise<number> {
  const rows = await getDb()
    .update(jobQuotes)
    .set({ status: "expired" })
    .where(and(or(eq(jobQuotes.status, "sent"), eq(jobQuotes.status, "viewed")), sqlBefore(now)))
    .returning({ id: jobQuotes._id });
  return rows.length;
}

const sqlBefore = (now: Date) => lt(jobQuotes.validUntil, now);

