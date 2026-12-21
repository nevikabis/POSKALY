import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers } from "@/lib/pg/schema";
import { normalizePhoneNumber } from "../../sms/phone";
import { sendSms } from "../../sms/sms";
import { isSmsReady } from "../../sms/sms-verification";
import { getSettings, getSettingsLean } from "../../settings/settings-store";
import { maskCode, windowWords } from "./delivery-rules";

/**
 * BT Wave 3 Lane L3 (D-787, 11-laundry.md "Pickup ও delivery"): a drop-off's door code sent to the customer.
 *
 * BT port wave 6: posmic sends it on WhatsApp first (a connected account, the customer's opt-in, an approved template,
 * the message log) and then SMS, in the branch's notice words. Posify has no WhatsApp accounts, notice templates or
 * message log, so the code goes by SMS only (Settings → SMS on and verified), in built-in words.
 *
 * - The plain code is never stored or logged: the SMS outbox keeps the masked words once its single attempt is over
 *   (`redactBodyAs`, no retry), and nothing goes to the customer's message history. Sent from the request after its
 *   commit, never queued as a job.
 * - Never throws: a channel that cannot send is a reason, and the caller shows the code to staff once instead.
 */

export const DOOR_CODE_NOTICE = "laundry_door_code" as const;

export type DoorCodeChannel = "whatsapp" | "sms";

export interface DoorCodeSend {
  /** The channel the code went out on; null: none (show it to staff once). */
  sentVia: DoorCodeChannel | null;
  /** Why each channel did not send. */
  reasons: Partial<Record<DoorCodeChannel, string>>;
}

export interface DoorCodeInput {
  errandId: string;
  number: string;
  customerId: string;
  locationId: string;
  /** The run's phone (the address's, or the customer's). */
  phone: string | null;
  windowStart: Date;
  windowEnd: Date;
  code: string;
  /** What makes this code one of several for the run (its time set): one message per code and channel. */
  generation: string;
}

/** posmic's notice dependencies (a test transport); nothing to inject for SMS here. */
export type NoticeDeps = Record<string, unknown>;

async function zoneOf(): Promise<string> {
  const general = ((await getSettingsLean()).general ?? {}) as { timezone?: unknown };
  return typeof general.timezone === "string" && general.timezone ? general.timezone : "UTC";
}

export async function sendDoorCode(input: DoorCodeInput, _deps: NoticeDeps = {}): Promise<DoorCodeSend> {
  const reasons: DoorCodeSend["reasons"] = { whatsapp: "not_connected" };
  try {
    const [customer] = await getDb().select({ phone: customers.phone }).from(customers).where(eq(customers._id, input.customerId)).limit(1);
    if (!customer) return { sentVia: null, reasons: { whatsapp: "no_customer", sms: "no_customer" } };
    const settings = await getSettingsLean();
    const general = (settings.general ?? {}) as { storeName?: string };
    const defaultCountry = (settings as { sms?: { defaultCountry?: unknown } }).sms?.defaultCountry;
    const phone = input.phone || customer.phone;
    const to = phone ? normalizePhoneNumber(phone, { defaultCountry }) : null;
    if (!to) {
      reasons.sms = "no_phone";
      return { sentVia: null, reasons };
    }
    const shop = general.storeName?.trim() || "Your laundry";
    const text = `${shop}: your door code for ${input.number} is ${input.code}. Delivery ${windowWords(input.windowStart, input.windowEnd, await zoneOf())}. Give it to the rider only.`;
    const key = `laundry-door:${input.errandId}:${input.generation}`;
    const result = await sendSms({ to, body: text, category: "notice", dedupeKey: `${key}:sms`, maxAttempts: 1, redactBodyAs: maskCode(text, input.code) });
    if (result.status === "sent") return { sentVia: "sms", reasons };
    reasons.sms = result.status === "duplicate" ? "already_sent" : (result.error ?? result.status);
    return { sentVia: null, reasons };
  } catch (error) {
    // Never the code: only that the send stopped.
    console.error(`[laundry] the door code for ${input.number} could not be sent:`, error instanceof Error ? error.message.split(/\n\s*params:/i)[0] : "unknown error");
    return { sentVia: null, reasons: { ...reasons, sms: reasons.sms ?? "error" } };
  }
}

/** Whether a channel could carry a code now (SMS on and verified): booking asks when the code waits for the rider. */
export async function doorCodeCanSend(_customerId: string): Promise<boolean> {
  try {
    return isSmsReady((await getSettings()) as Parameters<typeof isSmsReady>[0]);
  } catch {
    return false;
  }
}
