import "server-only";

import crypto from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { withTransaction } from "@/lib/pg/transaction";
import { kiosks, locations } from "@/lib/pg/schema";
import { hashKioskSecret, newKioskDeviceToken } from "./kiosk-auth";
import type { KioskDeviceDto, KioskKind } from "./contracts";

export const KIOSK_PAIRING_CODE_LENGTH = 8;
export const KIOSK_PAIRING_CODE_LIFETIME_MS = 15 * 60 * 1000;
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function normalizeKioskPairingCode(value: unknown): string {
  return String(value ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Eight readable, cryptographically random characters; no ambiguous I/O/1/0. */
export function newKioskPairingCode(): string {
  let code = "";
  while (code.length < KIOSK_PAIRING_CODE_LENGTH) {
    const byte = crypto.randomBytes(1)[0]!;
    const limit = 256 - (256 % PAIRING_ALPHABET.length);
    if (byte >= limit) continue;
    code += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length]!;
  }
  return code;
}

export function kioskPairingExpiry(now = new Date()): Date {
  return new Date(now.getTime() + KIOSK_PAIRING_CODE_LIFETIME_MS);
}

/**
 * Pairing is its own exception: it takes only a short-lived code, no device
 * cookie. The kiosk row is locked and its pairing hash cleared in the same
 * transaction as the new token hash, so simultaneous code use has one winner.
 */
export async function consumeKioskPairingCode(input: {
  code: string;
  now?: Date;
  requiredKind?: KioskKind;
}): Promise<{ device: KioskDeviceDto; token: string } | null> {
  const code = normalizeKioskPairingCode(input.code);
  if (code.length !== KIOSK_PAIRING_CODE_LENGTH) return null;
  const now = input.now ?? new Date();
  const codeHash = hashKioskSecret(code);
  return withTransaction("kiosk.pair", async (tx) => {
    const [candidate] = await tx
      .select({
        id: kiosks._id,
        kind: kiosks.kind,
        locationId: kiosks.locationId,
        defaultLocale: kiosks.defaultLocale,
        locationName: locations.name,
        active: kiosks.active,
        locationActive: locations.isActive,
      })
      .from(kiosks)
      .innerJoin(locations, eq(locations._id, kiosks.locationId))
      .where(and(eq(kiosks.pairingCodeHash, codeHash), gt(kiosks.pairingExpiresAt, now)))
      .for("update")
      .limit(1);
    if (!candidate || !candidate.active || !candidate.locationActive || (input.requiredKind && candidate.kind !== input.requiredKind)) {
      return null;
    }
    const token = newKioskDeviceToken();
    const [paired] = await tx
      .update(kiosks)
      .set({
        tokenHash: hashKioskSecret(token),
        pairingCodeHash: null,
        pairingExpiresAt: null,
        pairedAt: now,
        revokedAt: null,
      })
      .where(and(eq(kiosks._id, candidate.id), eq(kiosks.pairingCodeHash, codeHash), gt(kiosks.pairingExpiresAt, now)))
      .returning({ _id: kiosks._id });
    if (!paired) return null;
    return {
      token,
      device: {
        id: candidate.id,
        kind: candidate.kind,
        locationId: candidate.locationId,
        defaultLocale: candidate.defaultLocale,
        enabled: true,
        branchName: candidate.locationName,
      },
    };
  });
}
