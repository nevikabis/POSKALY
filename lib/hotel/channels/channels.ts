import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelAgents, hotelChannelMappings, hotelChannels, hotelRatePlans, hotelRoomTypes, locations, type HotelChannelMappingKind, type HotelChannelRow } from "@/lib/pg/schema";
import { requireTenantId } from "@/lib/port-shims/tenancy";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { createPaymentToken, paymentTokenDigest } from "./webhook-tokens";
import { readTenantSecrets, writeTenantSecret } from "@/lib/port-shims/tenant-secrets";
import { addDays, clean, failIf, idOrNotFound, isId, problemsBag, requireBranch, shopToday } from "../hotel-access";
import { auditOf, CHANNEL_KEYS, requireChannelKey, type HotelChannelActor } from "./channel-access";
import { markRoomTypesDirtyIn } from "./outbound";
import { channelAdapter, channelProviders } from "./providers/registry";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): a business's channel manager connections (`hotel_channels`) and their mappings.
 *
 * - A connection names its provider (an adapter id, ./providers/registry.ts), the hotel's property id there, the branch its
 *   bookings land in, the OTA as a hotel party (its commission on payouts), on/off. Its API key and webhook secret are tenant
 *   secrets (`writeTenantSecret`: sealed per tenant, never in a plain column; the row keeps the reference and the last four).
 * - The webhook address (`<API>/api/v1/public/pay/hotel-channel/<token>`) is made with the first save: the token names the
 *   business (online-payments/payment-tokens.ts, the resolver's webhook path) and is kept sealed; the row keeps its digest
 *   (the read-only role does not read it). A new address can be made at any time (the old one stops).
 * - On is allowed only with the webhook secret saved. Turning it on, and every room-type mapping, marks the type's next
 *   `INITIAL_PUSH_DAYS` nights for the push (the first full sync).
 * - Mappings: a room type or a rate plan of it to the channel's code (one active mapping per type, plan and code).
 *
 * `hotel.channels` reads and writes; another branch's connection is 404.
 */

export const WEBHOOK_PATH = "/api/v1/public/pay/hotel-channel/";
export const INITIAL_PUSH_DAYS = 365;
const PROPERTY_KEY = "hotel_channels_property_key";
const CODE_KEY = "hotel_channel_mappings_code_key";
const TYPE_KEY = "hotel_channel_mappings_room_type_key";
const PLAN_KEY = "hotel_channel_mappings_rate_plan_key";
const KEY_PATTERN = /^[\x21-\x7e]{8,300}$/;

const secretName = (channelId: string, what: "api-key" | "webhook-secret" | "webhook-token") => `hotel-channels.${channelId}.${what}`;
const last4 = (value: string) => value.slice(-4);

export interface ChannelInput {
  provider: string;
  name: string;
  propertyId: string;
  locationId: string;
  agentId?: string | null;
  enabled?: boolean;
  /** A new key (null removes it; absent keeps it). */
  apiKey?: string | null;
  webhookSecret?: string | null;
}

export interface ChannelMappingView {
  id: string;
  kind: HotelChannelMappingKind;
  roomTypeId: string;
  roomTypeName: string | null;
  ratePlanId: string | null;
  ratePlanName: string | null;
  channelCode: string;
}

export interface ChannelView {
  id: string;
  provider: string;
  providerLabel: string | null;
  name: string;
  propertyId: string;
  locationId: string;
  agentId: string | null;
  enabled: boolean;
  apiKeyLast4: string | null;
  webhookSecretLast4: string | null;
  /** The address to give the provider (path; the web puts the API's origin in front). */
  webhookPath: string | null;
  lastWebhookAt: string | null;
  lastPushAt: string | null;
  lastPushError: string | null;
  version: number;
  mappings: ChannelMappingView[];
}

async function mappingsOf(channelId: string, executor: Executor = db): Promise<ChannelMappingView[]> {
  const rows = await executor
    .select({ mapping: hotelChannelMappings, typeName: hotelRoomTypes.name, planName: hotelRatePlans.name })
    .from(hotelChannelMappings)
    .leftJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelChannelMappings.roomTypeId))
    .leftJoin(hotelRatePlans, eq(hotelRatePlans._id, hotelChannelMappings.ratePlanId))
    .where(and(eq(hotelChannelMappings.channelId, channelId), eq(hotelChannelMappings.status, "active")))
    .orderBy(asc(hotelChannelMappings.kind), asc(hotelChannelMappings.channelCode));
  return rows.map(({ mapping, typeName, planName }) => ({
    id: mapping._id,
    kind: mapping.kind,
    roomTypeId: mapping.roomTypeId,
    roomTypeName: typeName ?? null,
    ratePlanId: mapping.ratePlanId ?? null,
    ratePlanName: planName ?? null,
    channelCode: mapping.channelCode,
  }));
}

async function viewOf(row: HotelChannelRow): Promise<ChannelView> {
  const token = row.webhookTokenRef ? (await readTenantSecrets([row.webhookTokenRef])).get(row.webhookTokenRef) : undefined;
  return {
    id: row._id,
    provider: row.provider,
    providerLabel: channelAdapter(row.provider)?.label ?? null,
    name: row.name,
    propertyId: row.propertyId,
    locationId: row.locationId,
    agentId: row.agentId ?? null,
    enabled: row.enabled,
    apiKeyLast4: row.apiKeyLast4 ?? null,
    webhookSecretLast4: row.webhookSecretLast4 ?? null,
    webhookPath: token ? `${WEBHOOK_PATH}${token}` : null,
    lastWebhookAt: row.lastWebhookAt?.toISOString() ?? null,
    lastPushAt: row.lastPushAt?.toISOString() ?? null,
    lastPushError: row.lastPushError ?? null,
    version: row.version,
    mappings: await mappingsOf(row._id),
  };
}

async function channelRow(id: string, actor: HotelChannelActor, executor: Executor = db, lock = false): Promise<HotelChannelRow> {
  const channelId = idOrNotFound(id, "Channel not found");
  const query = executor.select().from(hotelChannels).where(eq(hotelChannels._id, channelId)).limit(1);
  const [row] = lock ? await query.for("update") : await query;
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Channel not found");
  return row;
}

export const listChannelProviders = (actor: HotelChannelActor) => {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  return channelProviders();
};

export async function findChannels(actor: HotelChannelActor): Promise<ChannelView[]> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const rows = await db.select().from(hotelChannels).orderBy(asc(hotelChannels.name));
  return Promise.all(rows.filter((row) => canAccessLocation(actor.scope, row.locationId)).map(viewOf));
}

export async function readChannel(id: string, actor: HotelChannelActor): Promise<ChannelView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  return viewOf(await channelRow(id, actor));
}

export function channelProblems(input: ChannelInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (!channelAdapter(clean(input.provider))) add("provider", "Pick a channel manager");
  const name = clean(input.name);
  if (!name) add("name", "Name the connection");
  else if (name.length > 120) add("name", "At most 120 characters");
  const property = clean(input.propertyId);
  if (!property) add("propertyId", "The hotel's id at the channel manager");
  else if (property.length > 80) add("propertyId", "At most 80 characters");
  if (!isId(input.locationId)) add("locationId", "Pick the branch");
  if (input.agentId !== undefined && input.agentId !== null && !isId(input.agentId)) add("agentId", "Pick the OTA");
  if (typeof input.apiKey === "string" && !KEY_PATTERN.test(input.apiKey)) add("apiKey", "8 to 300 characters, no spaces");
  if (typeof input.webhookSecret === "string" && !KEY_PATTERN.test(input.webhookSecret)) add("webhookSecret", "8 to 300 characters, no spaces");
  return problems;
}

export async function saveChannel(id: string | null, input: ChannelInput & { version?: number }, actor: HotelChannelActor): Promise<ChannelView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  failIf(channelProblems(input));
  const locationId = input.locationId.toLowerCase();
  requireBranch(actor, locationId);
  const agentId = input.agentId ? input.agentId.toLowerCase() : input.agentId === null ? null : undefined;
  const tenantId = requireTenantId();
  let channelId = id ? idOrNotFound(id, "Channel not found") : null;
  let turnedOn = false;
  try {
    await withTransaction("hotel.channel.save", async (tx) => {
      const [location] = await tx.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
      if (!location) throw new ValidationError({ locationId: ["Branch not found"] });
      if (agentId) {
        const [agent] = await tx.select({ id: hotelAgents._id }).from(hotelAgents).where(eq(hotelAgents._id, agentId)).limit(1);
        if (!agent) throw new ValidationError({ agentId: ["Agent not found"] });
      }
      const existing = channelId ? await channelRow(channelId, actor, tx, true) : null;
      if (existing && input.version !== undefined && input.version !== existing.version) throw new ConflictError("This connection was changed meanwhile: open it again", { version: existing.version });
      const rowId = existing?._id ?? (channelId = (await tx.insert(hotelChannels).values({ provider: clean(input.provider), name: clean(input.name), propertyId: clean(input.propertyId), locationId }).returning({ id: hotelChannels._id }))[0]!.id);
      const values: Partial<typeof hotelChannels.$inferInsert> = {
        provider: clean(input.provider),
        name: clean(input.name),
        propertyId: clean(input.propertyId),
        locationId,
        updatedAt: new Date(),
        version: (existing?.version ?? 0) + 1,
      };
      if (agentId !== undefined) values.agentId = agentId;
      if (typeof input.apiKey === "string") Object.assign(values, { apiKeyRef: await writeTenantSecret(tx, secretName(rowId, "api-key"), input.apiKey), apiKeyLast4: last4(input.apiKey) });
      if (input.apiKey === null) Object.assign(values, { apiKeyRef: null, apiKeyLast4: null });
      if (typeof input.webhookSecret === "string") Object.assign(values, { webhookSecretRef: await writeTenantSecret(tx, secretName(rowId, "webhook-secret"), input.webhookSecret), webhookSecretLast4: last4(input.webhookSecret) });
      if (input.webhookSecret === null) Object.assign(values, { webhookSecretRef: null, webhookSecretLast4: null });
      if (!existing?.webhookTokenDigest) {
        const token = createPaymentToken("webhook", tenantId);
        Object.assign(values, { webhookTokenRef: await writeTenantSecret(tx, secretName(rowId, "webhook-token"), token), webhookTokenDigest: paymentTokenDigest(token) });
      }
      const secretSet = values.webhookSecretRef !== undefined ? values.webhookSecretRef !== null : Boolean(existing?.webhookSecretRef);
      const enabled = input.enabled ?? existing?.enabled ?? false;
      if (enabled && !secretSet) throw new ValidationError({ webhookSecret: ["Save the webhook secret before turning the connection on"] });
      values.enabled = enabled;
      turnedOn = enabled && !existing?.enabled;
      await tx.update(hotelChannels).set(values).where(eq(hotelChannels._id, rowId));
      if (turnedOn) {
        const types = (await mappingsOf(rowId, tx)).filter((mapping) => mapping.kind === "room_type").map((mapping) => mapping.roomTypeId);
        const today = await shopToday();
        if (types.length) await markRoomTypesDirtyIn(tx, { channelIds: [rowId], roomTypeIds: types, fromNight: today, toNight: addDays(today, INITIAL_PUSH_DAYS) });
      }
      await audit(auditOf(actor), { action: existing ? "UPDATE" : "CREATE", resource: "hotelChannel", resourceId: rowId, resourceName: clean(input.name), metadata: { provider: values.provider, enabled, apiKey: typeof input.apiKey === "string" ? "changed" : input.apiKey === null ? "removed" : undefined, webhookSecret: typeof input.webhookSecret === "string" ? "changed" : input.webhookSecret === null ? "removed" : undefined } }, { tx });
    });
  } catch (error) {
    if (uniqueViolationConstraint(error) === PROPERTY_KEY) throw new ValidationError({ propertyId: ["Another connection of this channel manager has this property id"] });
    throw error;
  }
  return readChannel(channelId!, actor);
}

/** A new webhook address: the old one stops answering. */
export async function renewChannelWebhook(id: string, actor: HotelChannelActor): Promise<ChannelView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const tenantId = requireTenantId();
  let channelId = "";
  await withTransaction("hotel.channel.renewWebhook", async (tx) => {
    const row = await channelRow(id, actor, tx, true);
    channelId = row._id;
    const token = createPaymentToken("webhook", tenantId);
    await tx.update(hotelChannels).set({ webhookTokenRef: await writeTenantSecret(tx, secretName(row._id, "webhook-token"), token), webhookTokenDigest: paymentTokenDigest(token), version: row.version + 1, updatedAt: new Date() }).where(eq(hotelChannels._id, row._id));
    await audit(auditOf(actor), { action: "UPDATE", resource: "hotelChannel", resourceId: row._id, resourceName: row.name, metadata: { event: "webhook_renewed" } }, { tx });
  });
  return readChannel(channelId, actor);
}

export interface MappingInput {
  kind: HotelChannelMappingKind;
  roomTypeId: string;
  ratePlanId?: string | null;
  channelCode: string;
}

export async function saveChannelMapping(channelId: string, input: MappingInput, actor: HotelChannelActor): Promise<ChannelView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const { problems, add } = problemsBag();
  if (input.kind !== "room_type" && input.kind !== "rate_plan") add("kind", "A room type or a rate plan");
  if (!isId(input.roomTypeId)) add("roomTypeId", "Pick the room type");
  if (input.kind === "rate_plan" && !isId(input.ratePlanId)) add("ratePlanId", "Pick the rate plan");
  const code = clean(input.channelCode);
  if (!code) add("channelCode", "The channel's code");
  else if (code.length > 80) add("channelCode", "At most 80 characters");
  failIf(problems);
  const roomTypeId = input.roomTypeId.toLowerCase();
  const ratePlanId = input.kind === "rate_plan" ? input.ratePlanId!.toLowerCase() : null;
  let rowId = "";
  try {
    await withTransaction("hotel.channel.mapping", async (tx) => {
      const row = await channelRow(channelId, actor, tx, true);
      rowId = row._id;
      const [type] = await tx.select({ id: hotelRoomTypes._id }).from(hotelRoomTypes).where(eq(hotelRoomTypes._id, roomTypeId)).limit(1);
      if (!type) throw new ValidationError({ roomTypeId: ["Room type not found"] });
      if (ratePlanId) {
        const [plan] = await tx.select({ id: hotelRatePlans._id, roomTypeId: hotelRatePlans.roomTypeId }).from(hotelRatePlans).where(eq(hotelRatePlans._id, ratePlanId)).limit(1);
        if (!plan || plan.roomTypeId !== roomTypeId) throw new ValidationError({ ratePlanId: ["A rate plan of this room type"] });
      }
      await tx.insert(hotelChannelMappings).values({ channelId: row._id, kind: input.kind, roomTypeId, ratePlanId, channelCode: code });
      if (row.enabled) {
        const today = await shopToday();
        await markRoomTypesDirtyIn(tx, { channelIds: [row._id], roomTypeIds: [roomTypeId], fromNight: today, toNight: addDays(today, INITIAL_PUSH_DAYS) });
      }
      await tx.update(hotelChannels).set({ version: row.version + 1, updatedAt: new Date() }).where(eq(hotelChannels._id, row._id));
      await audit(auditOf(actor), { action: "UPDATE", resource: "hotelChannel", resourceId: row._id, resourceName: row.name, metadata: { event: "mapped", kind: input.kind, roomTypeId, ratePlanId, code } }, { tx });
    });
  } catch (error) {
    const constraint = uniqueViolationConstraint(error);
    if (constraint === CODE_KEY) throw new ValidationError({ channelCode: ["This code is mapped already"] });
    if (constraint === TYPE_KEY) throw new ValidationError({ roomTypeId: ["This room type is mapped already: remove its mapping first"] });
    if (constraint === PLAN_KEY) throw new ValidationError({ ratePlanId: ["This rate plan is mapped already: remove its mapping first"] });
    throw error;
  }
  return readChannel(rowId, actor);
}

export async function removeChannelMapping(channelId: string, mappingId: string, actor: HotelChannelActor): Promise<ChannelView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const id = idOrNotFound(mappingId, "Mapping not found");
  let rowId = "";
  await withTransaction("hotel.channel.unmap", async (tx) => {
    const row = await channelRow(channelId, actor, tx, true);
    rowId = row._id;
    const [mapping] = await tx.select().from(hotelChannelMappings).where(and(eq(hotelChannelMappings._id, id), eq(hotelChannelMappings.channelId, row._id))).limit(1);
    if (!mapping) throw new NotFoundError("Mapping not found");
    if (mapping.status !== "active") return;
    await tx.update(hotelChannelMappings).set({ status: "void", updatedAt: new Date() }).where(eq(hotelChannelMappings._id, id));
    await tx.update(hotelChannels).set({ version: row.version + 1, updatedAt: new Date() }).where(eq(hotelChannels._id, row._id));
    await audit(auditOf(actor), { action: "UPDATE", resource: "hotelChannel", resourceId: row._id, resourceName: row.name, metadata: { event: "unmapped", kind: mapping.kind, code: mapping.channelCode } }, { tx });
  });
  return readChannel(rowId, actor);
}
