import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, jobVisits, serviceJobs } from "@/lib/pg/schema";
import { appointmentZone } from "@/lib/appointments/appointment-config";
import { tenantHandle } from "@/lib/appointments/appointment-messages";
import { formatTime, formatWhen } from "@/lib/appointments/appointment-text";
import { appBaseUrl } from "@/lib/app-url";
import { sendEmailWithOutcome } from "@/lib/email/email";
import { escapeHtml } from "@/lib/email/escape-html";
import { formatCurrency } from "@/lib/intl/money";
import { laneNoticeText, queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { noticeDay } from "@/lib/port-shims/lane-notices";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { sendSms } from "@/lib/sms/sms";

/**
 * CG3 W3-T5 (F8.3, F8.6, F9.1): the messages a job sends, after the write committed, through the business's own SMS and email
 * senders (nothing goes out until Settings -> SMS / Email are set up), kept in the customer's message history as a service
 * message. WhatsApp is W4-T3's: a channel asked for that is not connected is skipped and left out of `channels`. Best effort:
 * the caller never fails because a message could not go.
 *
 * NT (D-660): the quote's and the ready message's words are the notice catalogue's (`job_quote_sent`, `job_ready`: the
 * branch's version, the business default, the built-in words; these words when none renders), and WhatsApp and Telegram
 * go through the module-notice job (`tellJobReady`; the quote's when the dialog asked for WhatsApp, job-quotes.ts).
 *
 * P3D (D-672): the field visit's message too (`job_visit_planned`), by text and email, and its connected notice is queued by
 * `planVisit` (job-work.ts); a cancelled visit the customer was told of is the `job_visit_cancelled` notice alone.
 */
export type JobMessageKind = "quote" | "ready" | "visit";
export type JobChannel = "sms" | "email" | "whatsapp";

export interface JobMessageOutcome {
  sent: boolean;
  channels: JobChannel[];
  reason?: string;
}

/** P3D (D-672): a field visit's fields: "Sat 6 Dec, 10:30" and "12:30" on the branch's clock, and where it is. */
export async function visitValues(visit: Pick<typeof jobVisits.$inferSelect, "startsAt" | "endsAt" | "address">, job: Pick<typeof serviceJobs.$inferSelect, "locationId" | "address">): Promise<Record<string, string>> {
  const zone = await appointmentZone(job.locationId);
  return { "visit.time": formatWhen(visit.startsAt, zone), "visit.ends": formatTime(visit.endsAt, zone), "visit.address": visit.address?.trim() || job.address?.trim() || "" };
}

export async function jobLinkUrl(token: string): Promise<string> {
  const handle = await tenantHandle();
  return `${appBaseUrl()}/${encodeURIComponent(handle ?? "")}/job-quote/${token}`;
}

export async function sendJobMessage(input: { jobId: string; kind: JobMessageKind; channels?: readonly JobChannel[]; quoteToken?: string; total?: number; validUntil?: Date | null; visitId?: string }): Promise<JobMessageOutcome> {
  const db = getDb();
  const [row] = await db
    .select({ job: serviceJobs, name: customers.name, phone: customers.phone, email: customers.email })
    .from(serviceJobs)
    .innerJoin(customers, eq(customers._id, serviceJobs.customerId))
    .where(eq(serviceJobs._id, input.jobId))
    .limit(1);
  if (!row) return { sent: false, channels: [], reason: "not_found" };
  const settings = await getSettingsLean();
  const shop = settings.general?.storeName?.trim() || "Your shop";
  const currency = (settings.general as { defaultCurrency?: string } | undefined)?.defaultCurrency ?? "ETB";
  const link = await jobLinkUrl(input.quoteToken ?? row.job.trackToken ?? "");
  const channels = input.channels ?? (["sms", "email"] as const);
  let body: string;
  let emailBody: string | null = null;
  let subject = `${shop}: ${row.job.number}`;
  if (input.kind === "quote" || input.kind === "ready") {
    const event = input.kind === "quote" ? ("job_quote_sent" as const) : ("job_ready" as const);
    const until = input.validUntil ? input.validUntil.toISOString().slice(0, 10) : "";
    const values = { "job.number": row.job.number, "job.item": row.job.itemName?.trim() || row.job.label, "job.link": link, ...(input.kind === "quote" ? { "job.total": formatCurrency(input.total ?? row.job.price, currency), "job.validUntil": noticeDay(until) } : {}) };
    const own = input.kind === "quote" ? `${shop}: the quote for ${row.job.number} is ${formatCurrency(input.total ?? row.job.price, currency)}.${until ? ` It is valid until ${until}.` : ""} Read and answer it here: ${link}` : `${shop}: your item for ${row.job.number} is ready to collect. Follow the job here: ${link}`;
    const [sms, email] = await Promise.all([
      channels.includes("sms") ? laneNoticeText({ event, channel: "sms", customerId: row.job.customerId, locationId: row.job.locationId, values }) : null,
      channels.includes("email") ? laneNoticeText({ event, channel: "email", customerId: row.job.customerId, locationId: row.job.locationId, values }) : null,
    ]);
    body = sms?.text ?? own;
    if (email?.subject) subject = email.subject;
    emailBody = email?.text ?? own;
  } else {
    // P3D (D-672): the visit's words are the notice catalogue's `job_visit_planned` (these words when none renders), on the
    // branch's clock; WhatsApp and Telegram follow through the module-notice job (job-work.ts `planVisit`).
    const [visit] = input.visitId ? await db.select().from(jobVisits).where(eq(jobVisits._id, input.visitId)).limit(1) : [];
    const window = visit ? await visitValues(visit, row.job) : null;
    const when = window ? `${window["visit.time"]} to ${window["visit.ends"]}` : "soon";
    const own = `${shop}: we will visit you for ${row.job.number} on ${when}. Follow the job here: ${link}`;
    const values = { "job.number": row.job.number, "job.item": row.job.itemName?.trim() || row.job.label, "job.link": link, ...(window ?? {}) };
    const [sms, email] = window
      ? await Promise.all([
          channels.includes("sms") ? laneNoticeText({ event: "job_visit_planned", channel: "sms", customerId: row.job.customerId, locationId: row.job.locationId, values }) : null,
          channels.includes("email") ? laneNoticeText({ event: "job_visit_planned", channel: "email", customerId: row.job.customerId, locationId: row.job.locationId, values }) : null,
        ])
      : [null, null];
    body = sms?.text ?? own;
    if (email?.subject) subject = email.subject;
    emailBody = email?.text ?? own;
  }
  const history = { customerId: row.job.customerId, kind: "service" as const, event: `job_${input.kind}`, sentBy: null };
  const sent: JobChannel[] = [];
  if (channels.includes("sms") && row.phone) {
    const to = normalizePhoneNumber(row.phone, { defaultCountry: (settings as { sms?: { defaultCountry?: unknown } }).sms?.defaultCountry });
    if (to) {
      const result = await sendSms({ to, body, category: "job", dedupeKey: `job:${row.job._id}:${input.kind}:${input.quoteToken ?? input.visitId ?? "now"}`, customerMessage: history });
      if (result.status !== "failed") sent.push("sms");
    }
  }
  if (channels.includes("email") && row.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) {
    const result = await sendEmailWithOutcome({
      to: row.email.toLowerCase(),
      subject,
      html: `<p>${escapeHtml(emailBody ?? body)}</p>`,
      text: emailBody ?? body,
      category: "job",
      settings,
      customerMessage: history,
    });
    if (result.sent) sent.push("email");
  }
  return { sent: sent.length > 0, channels: sent, ...(sent.length === 0 ? { reason: "no_channel" } : {}) };
}

/** "Tell the customer" when a job is ready (a move to Ready, a declined quote): its SMS and email now, WhatsApp and Telegram queued. */
export async function tellJobReady(jobId: string): Promise<void> {
  await sendJobMessage({ jobId: jobId.toLowerCase(), kind: "ready" }).catch(() => undefined);
  await queueModuleNotice({ notice: "job_ready", id: jobId });
}
