import { createHmac, timingSafeEqual } from "node:crypto";
import { ChannelMessageError, type ChannelKeys, type ChannelProvider, type ChannelProviderAdapter, type InboundReservation, type PushBatch, type PushResult } from "./types";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): the stand-in channel manager, for tests and for a business trying the flow before a real
 * provider's adapter exists. No network.
 *
 * - Inbound: a JSON body `{ propertyId, reservationId, version, action, arrival, departure, guest, rooms, total, currency,
 *   prepaid, commission, channel, note }`, signed in the header with `sha256=<hex HMAC-SHA256 of the raw body with the webhook
 *   secret>`.
 * - Outbound: every push is kept in memory (`standinPushes()`), so a test reads what would have been sent; a property id listed
 *   by `failStandinPushes` answers a retryable failure.
 */

const PUSHES_KEY = Symbol.for("posify.core.hotelChannelStandinPushes");
const FAIL_KEY = Symbol.for("posify.core.hotelChannelStandinFail");
type Slot = typeof globalThis & { [PUSHES_KEY]?: PushBatch[]; [FAIL_KEY]?: Set<string> };

export function standinPushes(): PushBatch[] {
  const slot = globalThis as Slot;
  slot[PUSHES_KEY] ??= [];
  return slot[PUSHES_KEY];
}

export function clearStandinPushes(): void {
  standinPushes().length = 0;
}

export function failStandinPushes(propertyId: string, fail = true): void {
  const slot = globalThis as Slot;
  slot[FAIL_KEY] ??= new Set();
  if (fail) slot[FAIL_KEY].add(propertyId);
  else slot[FAIL_KEY].delete(propertyId);
}

/** The header value the stand-in expects for a body (tests sign with it). */
export function standinSignature(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
const text = (value: unknown, max: number): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null);

export function readStandinReservation(rawBody: string): InboundReservation | null {
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    throw new ChannelMessageError("Not JSON");
  }
  if (!body || typeof body !== "object") throw new ChannelMessageError("Not a message");
  if (body.type === "ping") return null;
  const action = body.action;
  if (action !== "new" && action !== "modify" && action !== "cancel") throw new ChannelMessageError("action: new, modify or cancel");
  const externalId = text(body.reservationId, 80);
  const version = text(String(body.version ?? ""), 40);
  const propertyId = text(body.propertyId, 80);
  if (!externalId || !version || !propertyId) throw new ChannelMessageError("propertyId, reservationId and version are required");
  if (!isDay(body.arrival) || !isDay(body.departure) || body.departure <= body.arrival) throw new ChannelMessageError("arrival and departure as YYYY-MM-DD, departure after arrival");
  const guest = (body.guest ?? {}) as Record<string, unknown>;
  const rooms = Array.isArray(body.rooms) ? body.rooms : [];
  if (action !== "cancel" && rooms.length === 0) throw new ChannelMessageError("rooms: at least one");
  return {
    propertyId,
    externalId,
    version,
    action,
    arrival: body.arrival,
    departure: body.departure,
    guest: { name: text(guest.name, 160) ?? "Channel guest", phone: text(guest.phone, 40), email: text(guest.email, 160) },
    rooms: rooms.slice(0, 50).map((entry) => {
      const room = (entry ?? {}) as Record<string, unknown>;
      const roomCode = text(room.roomCode, 80);
      if (!roomCode) throw new ChannelMessageError("rooms[].roomCode is required");
      return { roomCode, rateCode: text(room.rateCode, 80), adults: Math.max(1, Math.min(20, Math.trunc(num(room.adults) ?? 1))), children: Math.max(0, Math.min(20, Math.trunc(num(room.children) ?? 0))), amount: num(room.amount) };
    }),
    total: Math.max(0, num(body.total) ?? 0),
    currency: text(body.currency, 3),
    prepaid: body.prepaid === true,
    commission: Math.max(0, num(body.commission) ?? 0),
    channelName: text(body.channel, 60),
    note: text(body.note, 500),
  };
}

class StandinProvider implements ChannelProvider {
  constructor(private readonly keys: ChannelKeys) {}

  verifyWebhook(rawBody: string, signature: string | null | undefined): boolean {
    if (!this.keys.webhookSecret || typeof signature !== "string") return false;
    const expected = Buffer.from(standinSignature(rawBody, this.keys.webhookSecret), "utf8");
    const given = Buffer.from(signature.trim(), "utf8");
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  readReservation(rawBody: string): InboundReservation | null {
    return readStandinReservation(rawBody);
  }

  async push(batch: PushBatch): Promise<PushResult> {
    const slot = globalThis as Slot;
    if (slot[FAIL_KEY]?.has(batch.propertyId)) return { ok: false, retryable: true, error: "The stand-in was told to fail" };
    standinPushes().push(structuredClone(batch));
    return { ok: true };
  }
}

export const standinChannelAdapter: ChannelProviderAdapter = {
  id: "standin",
  label: "Stand-in (testing)",
  open: (keys) => new StandinProvider(keys),
};
