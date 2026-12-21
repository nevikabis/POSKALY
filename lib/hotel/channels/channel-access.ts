import { hasPermission } from "../../access/permissions";
import { AuthorizationError } from "../../api/errors";
import type { AuditContext } from "../../audit";
import { isId, type HotelViewer } from "../hotel-access";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): what agents and the channel manager share, under the type-only feature `hotel.pms` (the
 * API's gate answers 403 MODULE_DISABLED for another type: the routes' ids start `hotel.`).
 *
 * Keys (the `hotel` group, config/permissions.config.ts):
 *   hotel.agents     travel agents, companies and OTAs: their commission and terms, a statement, paying their commission
 *   hotel.channels   channel manager connections (keys through the tenant secrets), room-type and rate-plan mappings, the
 *                    inbound review queue, OTA prepaid amounts and payouts, the reconciliation
 * Reading agents (to pick one on a booking): `hotel.agents` or any hotel reader.
 */
export const CHANNEL_KEYS = {
  agents: "hotel.agents",
  channels: "hotel.channels",
} as const;
export type ChannelKey = (typeof CHANNEL_KEYS)[keyof typeof CHANNEL_KEYS] | "hotel.view" | "hotel.reserve" | "hotel.setup";

export const AGENT_READERS: readonly ChannelKey[] = [CHANNEL_KEYS.agents, "hotel.view", "hotel.reserve", "hotel.setup"];

/** Who is asking, with the audit context their changes are logged under. */
export interface HotelChannelActor extends HotelViewer {
  name?: string;
  audit?: AuditContext;
}

export const auditOf = (actor: HotelChannelActor): AuditContext => actor.audit ?? { userId: actor.userId };
export const actorIdOf = (actor: Pick<HotelViewer, "userId">): string | null => (isId(actor.userId) ? actor.userId.toLowerCase() : null);

/** 403 naming the keys, any one of which would do. */
export function requireChannelKey(viewer: Pick<HotelViewer, "permissions">, keys: ChannelKey | readonly ChannelKey[], words = "You do not have permission to do this"): void {
  const list = typeof keys === "string" ? [keys] : keys;
  if (list.some((key) => hasPermission(viewer.permissions, key))) return;
  const refusal = new AuthorizationError(words);
  refusal.details = { permissions: [...list] };
  throw refusal;
}

/** The channel manager's own hand: a booking made, changed or cancelled by an inbound message, every branch. */
export const CHANNEL_SYSTEM_VIEWER: HotelViewer = {
  userId: "system:hotel-channel",
  permissions: ["hotel.view", "hotel.reserve", "hotel.rate_override"],
  scope: { locationIds: null, registerIds: null },
};
