import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointments, appointmentWaitlist, customers } from "@/lib/pg/schema";
import { appBaseUrl } from "@/lib/app-url";
import { sendEmailWithOutcome } from "@/lib/email/email";
import { escapeHtml } from "@/lib/email/escape-html";
import { formatCurrency } from "@/lib/intl/money";
import { laneNoticeText, laneSendConnected } from "@/lib/port-shims/lane-notices";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { sendSms } from "@/lib/sms/sms";
import { appointmentZone, branchCard, readAppointmentSettings } from "./appointment-config";
import type { MessageRule } from "./appointment-settings";
import { readAppointment, type AppointmentView } from "./appointment-store";
import { appointmentText, formatWhen, type AppointmentTextKey } from "./appointment-text";

/**
 * CG3 W3-T3 (F1 step 4, F3, F4, F5): the messages appointments send, after the write committed (a pg-boss job,
 * `appointments.message`, queued in the write's transaction). Through the business's own SMS and email senders
 * (Settings -> SMS, Settings -> Email; nothing goes out until they are set up), to the customer's number or address, kept
 * in the customer's message history as a service message. WhatsApp and Telegram are W4-T3's: a channel the settings name
 * that is not connected yet is skipped.
 *
 * Confirmation and the two reminders go out once each (their `*_sent_at` is claimed first); the others go as asked.
 */

export type AppointmentMessageKind =
  | "confirmation"
  | "held"
  | "confirmed_by_deposit"
  | "reminder24"
  | "reminder2"
  | "moved"
  | "cancelled"
  | "request_accepted"
  | "request_declined"
  | "request_expired"
  | "waitlist_offer"
  | "deposit_released";

export interface AppointmentMessageExtra {
  /** held, waitlist_offer: until when. */
  until?: string;
  /** held: the amount. */
  amount?: number;
  /** request_declined: the message; waitlist_offer: the link's token. */
  message?: string;
  token?: string;
  /** waitlist_offer: the time offered (the appointment named is none yet). */
  startsAt?: string;
}

const RULE_OF: Partial<Record<AppointmentMessageKind, "confirmation" | "reminder24" | "reminder2" | "moved">> = {
  confirmation: "confirmation",
  confirmed_by_deposit: "confirmation",
  reminder24: "reminder24",
  reminder2: "reminder2",
  moved: "moved",
};

const TEXT_OF: Record<AppointmentMessageKind, AppointmentTextKey> = {
  confirmation: "confirmation",
  held: "held",
  confirmed_by_deposit: "confirmedByDeposit",
  reminder24: "reminder24",
  reminder2: "reminder2",
  moved: "moved",
  cancelled: "cancelled",
  request_accepted: "requestAccepted",
  request_declined: "requestDeclined",
  request_expired: "requestExpired",
  waitlist_offer: "waitlistOffer",
  deposit_released: "depositReleased",
};

/** CG3 W4-J2 (W4-T3 wiring): the notice a message kind goes out as; the other kinds keep the lane's own words. */
const NOTICE_OF: Partial<Record<AppointmentMessageKind, "booking_confirmed" | "booking_reminder" | "booking_changed" | "booking_cancelled">> = {
  confirmation: "booking_confirmed",
  confirmed_by_deposit: "booking_confirmed",
  moved: "booking_changed",
  cancelled: "booking_cancelled",
  reminder24: "booking_reminder",
  reminder2: "booking_reminder",
};

/** BT port: Posify is one shop with no handle; the customer's manage page is not ported, so links are left out. */
export async function tenantHandle(): Promise<string | null> {
  return null;
}

/** The customer's manage page: `/{handle}/book/{token}`. */
export async function manageUrl(token: string): Promise<string> {
  const handle = await tenantHandle();
  return `${appBaseUrl()}/${encodeURIComponent(handle ?? "")}/book/${token}`;
}

/** The booking page of the shop, for "book another time". */
export async function bookingPageUrl(): Promise<string> {
  const handle = await tenantHandle();
  return `${appBaseUrl()}/${encodeURIComponent(handle ?? "")}/book`;
}

export interface MessageOutcome {
  sent: boolean;
  channels: string[];
  reason?: string;
}

/** Sends one message, after the write committed. The link in it is the appointment's own manage token. */
export async function sendAppointmentMessage(input: { appointmentId: string; kind: AppointmentMessageKind; extra?: AppointmentMessageExtra; now?: Date }): Promise<MessageOutcome> {
  const appointment = await readAppointment(input.appointmentId);
  if (!appointment) return { sent: false, channels: [], reason: "not_found" };
  const settings = await readAppointmentSettings();
  const ruleName = RULE_OF[input.kind];
  const rule: MessageRule = ruleName ? settings[ruleName] : { on: true, channels: ["sms", "email"] };
  if (!rule.on) return { sent: false, channels: [], reason: "off" };
  if (input.kind === "confirmation" || input.kind === "reminder24" || input.kind === "reminder2") {
    const claimed = await claimOnce(appointment, input.kind, input.now ?? new Date());
    if (!claimed) return { sent: false, channels: [], reason: "already_sent" };
  }
  return deliver(appointment, input.kind, rule.channels, input.extra ?? {});
}

async function claimOnce(appointment: AppointmentView, kind: "confirmation" | "reminder24" | "reminder2", now: Date): Promise<boolean> {
  const column = kind === "confirmation" ? { confirmationSentAt: now } : kind === "reminder24" ? { reminder24SentAt: now } : { reminder2SentAt: now };
  const target = kind === "confirmation" ? appointments.confirmationSentAt : kind === "reminder24" ? appointments.reminder24SentAt : appointments.reminder2SentAt;
  const rows = await getDb().update(appointments).set(column).where(and(eq(appointments._id, appointment.id), isNull(target))).returning({ id: appointments._id });
  return rows.length === 1;
}

async function deliver(appointment: AppointmentView, kind: AppointmentMessageKind, channels: readonly string[], extra: AppointmentMessageExtra): Promise<MessageOutcome> {
  const settings = await getSettingsLean();
  const zone = await appointmentZone(appointment.locationId);
  const branch = await branchCard(appointment.locationId);
  const shop = settings.general?.storeName?.trim() || "Your shop";
  const token = extra.token ?? (await manageTokenOf(appointment.id));
  const link = token ? await manageUrl(token) : await bookingPageUrl();
  const startsAt = extra.startsAt ? new Date(extra.startsAt) : appointment.startsAt;
  const currency = (settings.general as { defaultCurrency?: string } | undefined)?.defaultCurrency ?? "ETB";
  const body = appointmentText(TEXT_OF[kind], {
    shop,
    number: appointment.number,
    when: formatWhen(startsAt, zone),
    branch: branch?.name ?? shop,
    link,
    until: extra.until ? formatWhen(new Date(extra.until), zone) : "",
    amount: extra.amount ? formatCurrency(extra.amount, currency) : "",
    message: extra.message ?? appointmentText("declineDefault", { when: formatWhen(appointment.startsAt, zone) }),
  });
  const history = { customerId: appointment.customerId, kind: "service" as const, event: `appointment_${kind}`, sentBy: null };
  // The catalogue's words (branch version, business default, built-in) for the kinds that have a notice.
  const noticeEvent = NOTICE_OF[kind];
  const noticeValues = { "booking.number": appointment.number, "booking.time": formatWhen(startsAt, zone), "manage.link": link };
  const smsNotice = noticeEvent ? await laneNoticeText({ event: noticeEvent, channel: "sms", customerId: appointment.customerId, locationId: appointment.locationId, values: noticeValues }) : null;
  const emailNotice = noticeEvent ? await laneNoticeText({ event: noticeEvent, channel: "email", customerId: appointment.customerId, locationId: appointment.locationId, values: noticeValues }) : null;
  const sentVia: string[] = [];
  if (channels.includes("sms") && appointment.customerPhone) {
    const to = normalizePhoneNumber(appointment.customerPhone, { defaultCountry: (settings as { sms?: { defaultCountry?: unknown } }).sms?.defaultCountry });
    if (to) {
      const result = await sendSms({ to, body: smsNotice?.text ?? body, category: "appointment", dedupeKey: `appointment:${appointment.id}:${kind}:${startsAt.getTime()}`, customerMessage: history });
      if (result.status !== "failed") sentVia.push("sms");
    }
  }
  if (channels.includes("email") && appointment.customerEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(appointment.customerEmail)) {
    const result = await sendEmailWithOutcome({
      to: appointment.customerEmail.toLowerCase(),
      subject: emailNotice?.subject ?? appointmentText("emailSubject", { shop, number: appointment.number }),
      html: `<p>${escapeHtml(emailNotice?.text ?? body)}</p>`,
      text: emailNotice?.text ?? body,
      category: "appointment",
      settings,
      customerMessage: history,
    });
    if (result.sent) sentVia.push("email");
  }
  // Only the reminders raise no event: send them to WhatsApp and Telegram here. Confirmation, change and cancellation
  // are sent by the notice handler (calling both would send twice under different keys).
  if (kind === "reminder24" || kind === "reminder2") {
    await laneSendConnected({ event: "booking_reminder", customerId: appointment.customerId, locationId: appointment.locationId, values: noticeValues, dedupeKey: `appointment:${appointment.id}:${kind}:${startsAt.getTime()}` });
  }
  return { sent: sentVia.length > 0, channels: sentVia, ...(sentVia.length === 0 ? { reason: "no_channel" } : {}) };
}

async function manageTokenOf(appointmentId: string): Promise<string | null> {
  const [row] = await getDb().select({ token: appointments.publicToken }).from(appointments).where(eq(appointments._id, appointmentId)).limit(1);
  return row?.token ?? null;
}

/** Sends a waiting-list offer: the time held for the customer and the link they answer by (F5 step 2). */
export async function sendWaitlistOffer(input: { waitlistId: string; extra: AppointmentMessageExtra }): Promise<MessageOutcome> {
  const [entry] = await getDb().select().from(appointmentWaitlist).where(eq(appointmentWaitlist._id, input.waitlistId)).limit(1);
  if (!entry || entry.status !== "offered" || !entry.offeredStartsAt || !entry.offerToken) return { sent: false, channels: [], reason: "not_offered" };
  const [person] = await getDb().select({ name: customers.name, phone: customers.phone, email: customers.email }).from(customers).where(eq(customers._id, entry.customerId)).limit(1);
  if (!person) return { sent: false, channels: [], reason: "no_customer" };
  const settings = await readAppointmentSettings();
  const rule = settings.confirmation;
  const channels = rule.channels.length > 0 ? rule.channels : ["sms"];
  const shopSettings = await getSettingsLean();
  const zone = await appointmentZone(entry.locationId);
  const shop = shopSettings.general?.storeName?.trim() || "Your shop";
  const link = `${await bookingPageUrl()}?offer=${entry.offerToken}`;
  const body = appointmentText("waitlistOffer", { shop, when: formatWhen(entry.offeredStartsAt, zone), until: entry.offeredUntil ? formatWhen(entry.offeredUntil, zone) : "", link });
  const history = { customerId: entry.customerId, kind: "service" as const, event: "appointment_waitlist_offer", sentBy: null };
  const via: string[] = [];
  if (channels.includes("sms") && person.phone) {
    const to = normalizePhoneNumber(person.phone, { defaultCountry: (shopSettings as { sms?: { defaultCountry?: unknown } }).sms?.defaultCountry });
    if (to && (await sendSms({ to, body, category: "appointment", dedupeKey: `waitlist:${entry._id}:${entry.offeredStartsAt.getTime()}`, customerMessage: history })).status !== "failed") via.push("sms");
  }
  if (channels.includes("email") && person.email && /^[^s@]+@[^s@]+.[^s@]+$/.test(person.email)) {
    const result = await sendEmailWithOutcome({ to: person.email.toLowerCase(), subject: `${shop}: a time opened up`, html: `<p>${escapeHtml(body)}</p>`, text: body, category: "appointment", settings: shopSettings, customerMessage: history });
    if (result.sent) via.push("email");
  }
  return { sent: via.length > 0, channels: via, ...(via.length === 0 ? { reason: "no_channel" } : {}) };
}
