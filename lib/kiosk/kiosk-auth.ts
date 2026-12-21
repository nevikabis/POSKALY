import "server-only";

import crypto from "node:crypto";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { AuthenticationError, NotFoundError } from "@/lib/api/errors";
import { getDb } from "@/lib/pg/client";
import { kiosks, locations } from "@/lib/pg/schema";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import type { KioskDeviceDto, KioskKind } from "./contracts";

/** Cookie name reserved for Wave 3's public kiosk routes. */
export const KIOSK_DEVICE_COOKIE = "posify_kiosk";
export const KIOSK_TOKEN_BYTES = 32;
export const KIOSK_HEARTBEAT_WRITE_MS = 5 * 60 * 1000;

export function hashKioskSecret(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function newKioskDeviceToken(): string {
  return crypto.randomBytes(KIOSK_TOKEN_BYTES).toString("base64url");
}

function deviceDto(row: {
  id: string;
  kind: KioskKind;
  locationId: string;
  defaultLocale: string;
  locationName?: string;
}): KioskDeviceDto {
  return { id: row.id, kind: row.kind, locationId: row.locationId, defaultLocale: row.defaultLocale, enabled: true, ...(row.locationName ? { branchName: row.locationName } : {}) };
}

/**
 * Authenticate a device token without looking at the master switch. Pairing,
 * catalog and new order routes add the intake gate; heartbeat/recovery keep
 * working for a valid pre-existing device after the switch is turned off.
 */
export async function authenticateKioskToken(token: string | null | undefined): Promise<KioskDeviceDto | null> {
  if (!token || token.length < 32) return null;
  const [row] = await getDb()
    .select({
      id: kiosks._id,
      kind: kiosks.kind,
      locationId: kiosks.locationId,
      defaultLocale: kiosks.defaultLocale,
      locationName: locations.name,
    })
    .from(kiosks)
    .innerJoin(locations, eq(locations._id, kiosks.locationId))
    .where(and(eq(kiosks.tokenHash, hashKioskSecret(token)), eq(kiosks.active, true), eq(locations.isActive, true)))
    .limit(1);
  return row ? deviceDto(row) : null;
}

export async function requireKioskDevice(
  token: string | null | undefined,
  options: { kind?: KioskKind } = {},
): Promise<KioskDeviceDto> {
  const device = await authenticateKioskToken(token);
  if (!device || (options.kind && device.kind !== options.kind)) {
    const error = new AuthenticationError("This kiosk device is not paired or is no longer active");
    error.code = "KIOSK_DEVICE_INVALID";
    throw error;
  }
  return device;
}

/** The master switch only blocks new customer intake. */
export function kioskNewIntakeEnabled(settings: { pos?: unknown } | null | undefined): boolean {
  return normalizePosSettings(settings?.pos).kiosk.enabled;
}

export function requireKioskNewIntake(settings: { pos?: unknown } | null | undefined): void {
  if (kioskNewIntakeEnabled(settings)) return;
  const error = new NotFoundError("Kiosk ordering");
  error.code = "KIOSK_INTAKE_DISABLED";
  throw error;
}

/** Recovery is limited to the device that created the order, even while intake is off. */
export function canRecoverKioskOrder(device: KioskDeviceDto, kioskId: string): boolean {
  return device.kind === "order" && device.id === kioskId;
}

/** Update `last_seen_at` at most once per five minutes; revocation wins every later request. */
export async function recordKioskHeartbeat(device: KioskDeviceDto, now = new Date()): Promise<void> {
  const staleBefore = new Date(now.getTime() - KIOSK_HEARTBEAT_WRITE_MS);
  await getDb()
    .update(kiosks)
    .set({ lastSeenAt: now })
    .where(
      and(
        eq(kiosks._id, device.id),
        eq(kiosks.active, true),
        or(isNull(kiosks.lastSeenAt), lte(kiosks.lastSeenAt, staleBefore)),
      ),
    );
}
