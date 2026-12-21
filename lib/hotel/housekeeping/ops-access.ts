import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { HOTEL_NO_SHOW_RULES, hotelOpsSettings as opsSettingsTable, type HotelNoShowRule } from "@/lib/pg/schema";
import { hasPermission } from "../../access/permissions";
import { AuthorizationError } from "../../api/errors";
import type { AuditContext } from "../../audit";
import { newId } from "../../ids";
import { failIf, HOTEL_KEYS, problemsBag, wholeIn, type HotelViewer } from "../hotel-access";

/**
 * BT Wave 2 Lane H3 (D-785): what a hotel's operations share (housekeeping, lost and found, rooms out of order through
 * maintenance, the PMS reports), under the type-only feature `hotel.pms` like the rest of the hotel (the API's gate answers
 * 403 MODULE_DISABLED for another type: the routes' ids start `hotel.`).
 *
 * Keys (the `hotel` group, config/permissions.config.ts):
 *   hotel.housekeeping   work the housekeeping board: assign, start, finish, inspect (not one's own cleaning), reopen,
 *                        cancel, write notes
 *   hotel.lost_found     record found items, move them, hand them back with a signature, dispose or donate after the keep days
 *   hotel.reports        occupancy, ADR, RevPAR, arrivals and departures, no-shows and cancellations, housekeeping times,
 *                        rooms out of order; BT H6 (D-790): the folio reconciliation, every report's CSV and PDF
 *   hotel.housekeeping_supervise  BT H6 (D-790): inspect a cleaned room and reopen a task (never one's own cleaning), and
 *                        keep the room types' checklists
 * Reading the board and the lost-and-found list: those keys or any hotel reader (`hotel.view`, `hotel.reserve`,
 * `hotel.setup`). A room's assets and out of order through maintenance: `hotel.setup`.
 */

export const HOTEL_OPS_KEYS = {
  housekeeping: "hotel.housekeeping",
  lostFound: "hotel.lost_found",
  reports: "hotel.reports",
  /** BT H6 (D-790): inspection and reopening are a supervisor's. */
  supervise: "hotel.housekeeping_supervise",
} as const;
export type HotelOpsKey = (typeof HOTEL_OPS_KEYS)[keyof typeof HOTEL_OPS_KEYS] | (typeof HOTEL_KEYS)[keyof typeof HOTEL_KEYS];

/** Whoever reads the housekeeping board. */
export const HOUSEKEEPING_READERS: readonly HotelOpsKey[] = [HOTEL_OPS_KEYS.housekeeping, HOTEL_KEYS.view, HOTEL_KEYS.reserve, HOTEL_KEYS.setup];
/** Whoever reads the lost-and-found list. */
export const LOST_FOUND_READERS: readonly HotelOpsKey[] = [HOTEL_OPS_KEYS.lostFound, HOTEL_KEYS.view, HOTEL_KEYS.reserve, HOTEL_KEYS.setup];

/** Who is asking, with the audit context their changes are logged under (the API passes the request's; core falls back to the id). */
export interface HotelOpsActor extends HotelViewer {
  name?: string;
  audit?: AuditContext;
}

export function auditOf(actor: HotelOpsActor): AuditContext {
  return actor.audit ?? { userId: actor.userId };
}

/** 403 naming the keys, any one of which would do. */
export function requireOps(viewer: Pick<HotelViewer, "permissions">, keys: HotelOpsKey | readonly HotelOpsKey[], words = "You do not have permission to do this"): void {
  const list = typeof keys === "string" ? [keys] : keys;
  if (list.some((key) => hasPermission(viewer.permissions, key))) return;
  const refusal = new AuthorizationError(words);
  refusal.details = { permissions: [...list] };
  throw refusal;
}

export function mayOps(viewer: Pick<HotelViewer, "permissions">, key: HotelOpsKey): boolean {
  return hasPermission(viewer.permissions, key);
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────

export interface HotelOpsSettings {
  /** Days a found item is kept before it may be disposed of or donated. */
  lostKeepDays: number;
  /** A stay-over cleaning task each day for every occupied room. */
  stayOverCleaning: boolean;
  /** An inspection after every cleaning (done rooms wait for it on the board). */
  inspectionRequired: boolean;
  /** BT H6 (D-790): the hour (0–23, the shop's clock) the night audit runs at. */
  auditHour: number;
  /** BT H6 (D-790): `at_audit` marks a confirmed booking not checked in by its first night's audit a no-show; `off` does not. */
  noShowRule: HotelNoShowRule;
  /** HC lane D (D-813, HC-23): the owner may inspect a room they cleaned themselves (off by default). */
  ownerSelfInspect: boolean;
}

export const HOTEL_OPS_DEFAULTS: HotelOpsSettings = { lostKeepDays: 90, stayOverCleaning: true, inspectionRequired: true, auditHour: 2, noShowRule: "at_audit", ownerSelfInspect: false };

export async function hotelOpsSettings(): Promise<HotelOpsSettings> {
  const [row] = await db.select().from(opsSettingsTable).limit(1);
  return row
    ? { lostKeepDays: row.lostKeepDays, stayOverCleaning: row.stayOverCleaning, inspectionRequired: row.inspectionRequired, auditHour: row.auditHour, noShowRule: row.noShowRule, ownerSelfInspect: row.ownerSelfInspect }
    : { ...HOTEL_OPS_DEFAULTS };
}

/** HC lane D (D-813, HC-13): whether the night audit's first catch-up has finished (none saved: not yet). */
export async function auditCaughtUp(): Promise<boolean> {
  const [row] = await db.select({ at: opsSettingsTable.auditCaughtUpAt }).from(opsSettingsTable).limit(1);
  return Boolean(row?.at);
}

/** HC lane D (D-813, HC-13): the first catch-up finished: later runs mark late arrivals no-shows as usual (once; a second call keeps the first instant). */
export async function markAuditCaughtUp(now: Date = new Date()): Promise<void> {
  const [row] = await db.select({ id: opsSettingsTable._id, at: opsSettingsTable.auditCaughtUpAt }).from(opsSettingsTable).limit(1);
  if (row?.at) return;
  if (row) await db.update(opsSettingsTable).set({ auditCaughtUpAt: now, updatedAt: now }).where(eq(opsSettingsTable._id, row.id));
  else await db.insert(opsSettingsTable).values({ _id: newId(), ...HOTEL_OPS_DEFAULTS, auditCaughtUpAt: now }).onConflictDoUpdate({ target: [opsSettingsTable.singleton], set: { auditCaughtUpAt: now, updatedAt: now } });
}

export function opsSettingsProblems(input: Partial<HotelOpsSettings>): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (input.lostKeepDays !== undefined && !wholeIn(input.lostKeepDays, 1, 3650)) add("lostKeepDays", "1 to 3,650 days");
  if (input.stayOverCleaning !== undefined && typeof input.stayOverCleaning !== "boolean") add("stayOverCleaning", "Yes or no");
  if (input.inspectionRequired !== undefined && typeof input.inspectionRequired !== "boolean") add("inspectionRequired", "Yes or no");
  if (input.auditHour !== undefined && !wholeIn(input.auditHour, 0, 23)) add("auditHour", "An hour from 0 to 23");
  if (input.noShowRule !== undefined && !(HOTEL_NO_SHOW_RULES as readonly string[]).includes(input.noShowRule)) add("noShowRule", "At the night audit, or off");
  if (input.ownerSelfInspect !== undefined && typeof input.ownerSelfInspect !== "boolean") add("ownerSelfInspect", "Yes or no");
  return problems;
}

export async function readHotelOpsSettings(viewer: HotelViewer): Promise<HotelOpsSettings> {
  requireOps(viewer, [...HOUSEKEEPING_READERS, HOTEL_OPS_KEYS.lostFound]);
  return hotelOpsSettings();
}

/** Changes the fields sent (`hotel.setup`). */
export async function saveHotelOpsSettings(input: Partial<HotelOpsSettings>, viewer: HotelViewer): Promise<HotelOpsSettings> {
  requireOps(viewer, HOTEL_KEYS.setup);
  failIf(opsSettingsProblems(input));
  const current = await hotelOpsSettings();
  const next = { ...current, ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) } as HotelOpsSettings;
  const [row] = await db.select({ id: opsSettingsTable._id }).from(opsSettingsTable).limit(1);
  if (row) await db.update(opsSettingsTable).set({ ...next, updatedAt: new Date() }).where(eq(opsSettingsTable._id, row.id));
  else await db.insert(opsSettingsTable).values({ _id: newId(), ...next }).onConflictDoUpdate({ target: [opsSettingsTable.singleton], set: { ...next, updatedAt: new Date() } });
  return hotelOpsSettings();
}
