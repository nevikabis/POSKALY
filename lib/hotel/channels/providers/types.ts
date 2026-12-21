/**
 * BT Wave 3 Lane H4 Hotel (D-788): what a channel manager adapter does, provider-neutral. One adapter per provider id
 * (./registry.ts); the services never speak a provider's own words. An inbound message is checked by its signature before
 * anything is read or written, then read into an `InboundReservation`; the outbound push hands the adapter the nights of one
 * room type at a time (availability, rate, restrictions) in the channel's codes.
 */

export interface ChannelKeys {
  /** The provider's API key (outbound calls); null when it was never saved. */
  apiKey: string | null;
  /** The shared secret the provider signs its webhooks with. */
  webhookSecret: string | null;
  /** The hotel's id at the provider. */
  propertyId: string;
}

export interface InboundRoom {
  /** The channel's room type code (mapped to a room type). */
  roomCode: string;
  /** The channel's rate plan code (mapped to a rate plan); null: the room type's default plan. */
  rateCode: string | null;
  adults: number;
  children: number;
  /** What the channel charges for this room over the stay (its currency); null when not given. */
  amount: number | null;
}

export interface InboundReservation {
  /** The property the message is for: a message naming another property is refused. */
  propertyId: string;
  externalId: string;
  /** The reservation's version at the channel (a modification number or a timestamp): one message per version. */
  version: string;
  action: "new" | "modify" | "cancel";
  arrival: string;
  departure: string;
  guest: { name: string; phone: string | null; email: string | null };
  rooms: InboundRoom[];
  /** The stay's total at the channel. */
  total: number;
  currency: string | null;
  /** The guest paid the OTA (Booking.com "payments by", Expedia Collect): the OTA pays the hotel. */
  prepaid: boolean;
  /** What the OTA keeps (its commission), when it says. */
  commission: number;
  /** The OTA's name as the channel reports it (Booking.com, Agoda…). */
  channelName: string | null;
  note: string | null;
}

export interface PushNight {
  night: string;
  /** Rooms of the type still free that night. */
  available: number;
  /** The mapped rate plans' price that night (the channel's code → price); empty when no plan is mapped. */
  rates: Array<{ rateCode: string; price: number; minStay: number }>;
  /** Not sold that night (no room left, the type closed, out of order). */
  closed: boolean;
}

export interface PushBatch {
  propertyId: string;
  roomCode: string;
  nights: PushNight[];
}

export type PushResult = { ok: true } | { ok: false; retryable: boolean; error: string };

export interface ChannelProvider {
  /** The raw body's signature with the webhook secret; false refuses the message before any write. */
  verifyWebhook(rawBody: string, signature: string | null | undefined): boolean;
  /** The message read into the neutral shape; null when it is not a reservation message (a ping, a test). Throws on a malformed one. */
  readReservation(rawBody: string): InboundReservation | null;
  /** Availability, rates and restrictions of one room type over nights. */
  push(batch: PushBatch): Promise<PushResult>;
}

export interface ChannelProviderAdapter {
  id: string;
  /** Shown in Settings. */
  label: string;
  /** Opens the provider with the business's keys. */
  open(keys: ChannelKeys): ChannelProvider;
}

/** A malformed inbound message (answered 400: the provider shows it in its delivery log). */
export class ChannelMessageError extends Error {}
