import "server-only";

import { and, asc, eq, gt, isNotNull, isNull, lt, or } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { assertLocationAccess, canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { auditInTransaction, createSystemAuditContext } from "@/lib/audit";
import { isValidId } from "@/lib/ids";
import { hashKioskSecret, newKioskDeviceToken } from "@/lib/kiosk/kiosk-auth";
import { KIOSK_PAIRING_CODE_LENGTH, kioskPairingExpiry, newKioskPairingCode, normalizeKioskPairingCode } from "@/lib/kiosk/pairing";
import { db } from "@/lib/pg/client";
import { locations, rstKitchenScreens } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import type { KitchenScreen } from "./kitchen-screen";
import type { RestaurantActor } from "./restaurant-actor";

/**
 * Kitchen screens (Posmic RST13, RG-11, D-371): a kitchen display paired to one branch works its tickets with no one
 * signed in. A manager (`restaurant.manage`, at the branch) names a screen and gets a pairing code; the screen's own page
 * trades the code for a long-lived device token, kept in an httpOnly cookie; every kitchen route then reads the cookie
 * (kitchen-request.ts) and acts as a kitchen hand of that branch alone (kitchen-screen.ts). A screen is revoked, never
 * deleted; a revoked or unpaired one is refused like an unknown token.
 *
 * In this app: no platform devices table, so a screen is an `rst_kitchen_screens` row, paired exactly as a kiosk is
 * (lib/kiosk/pairing.ts: the same code alphabet and lifetime, only SHA-256 hashes kept, one winner when a code is used
 * twice at once). Its changes are Activity log lines under `settings`, as a kiosk's are.
 */

export const KITCHEN_SCREEN_COOKIE = "posify_kitchen_screen";
/** How often a screen in use writes that it was seen (a screen polls every few seconds; the list needs minutes). */
export const KITCHEN_SCREEN_SEEN_WRITE_MS = 5 * 60 * 1000;
const NAME_MAX = 60;

export type KitchenScreenState = "waiting" | "paired" | "revoked";

export interface KitchenScreenView {
  id: string;
  locationId: string;
  name: string;
  state: KitchenScreenState;
  pairingExpiresAt: Date | null;
  pairedAt: Date | null;
  lastSeenAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

type ScreenRow = typeof rstKitchenScreens.$inferSelect;

function stateOf(row: ScreenRow): KitchenScreenState {
  if (row.tokenHash) return "paired";
  if (row.revokedAt && !row.pairingCodeHash) return "revoked";
  return "waiting";
}

function viewOf(row: ScreenRow): KitchenScreenView {
  return {
    id: row._id,
    locationId: row.locationId,
    name: row.name,
    state: stateOf(row),
    pairingExpiresAt: row.pairingCodeHash ? (row.pairingExpiresAt ?? null) : null,
    pairedAt: row.pairedAt ?? null,
    lastSeenAt: row.lastSeenAt ?? null,
    revokedAt: row.revokedAt ?? null,
    createdAt: row.createdAt,
  };
}

function nameOf(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name) throw new ValidationError({ name: ["Name the screen"] });
  if (name.length > NAME_MAX) throw new ValidationError({ name: [`At most ${NAME_MAX} characters`] });
  return name;
}

async function requireScreen(scope: LocationScope, id: string): Promise<ScreenRow> {
  const screenId = String(id ?? "").trim().toLowerCase();
  const [row] = isValidId(screenId) ? await db.select().from(rstKitchenScreens).where(eq(rstKitchenScreens._id, screenId)).limit(1) : [];
  if (!row || !canAccessLocation(scope, row.locationId)) throw new NotFoundError("Kitchen screen");
  return row;
}

/** A branch's screens, by name. */
export async function listKitchenScreens(scope: LocationScope, locationId: string): Promise<KitchenScreenView[]> {
  assertLocationAccess(scope, locationId);
  const rows = await db.select().from(rstKitchenScreens).where(eq(rstKitchenScreens.locationId, locationId)).orderBy(asc(rstKitchenScreens.name), asc(rstKitchenScreens._id)).limit(200);
  return rows.map(viewOf);
}

/** Names a new screen at a branch of the manager's and issues its first pairing code (shown once, never stored). */
export async function createKitchenScreen(
  actor: RestaurantActor,
  input: { locationId: unknown; name: unknown },
  options: { now?: Date } = {},
): Promise<{ screen: KitchenScreenView; pairingCode: string; pairingExpiresAt: Date }> {
  const locationId = String(input.locationId ?? "").trim().toLowerCase();
  if (!isValidId(locationId)) throw new ValidationError({ locationId: ["Choose the branch"] });
  assertLocationAccess(actor.scope, locationId);
  const name = nameOf(input.name);
  const [branch] = await db.select({ isActive: locations.isActive }).from(locations).where(eq(locations._id, locationId)).limit(1);
  if (!branch || branch.isActive === false) throw new NotFoundError("Branch");
  const now = options.now ?? new Date();
  const pairingCode = newKioskPairingCode();
  const pairingExpiresAt = kioskPairingExpiry(now);
  const row = await withTransaction("restaurant.kitchenScreen.create", async (tx) => {
    const [created] = await tx
      .insert(rstKitchenScreens)
      .values({ locationId, name, pairingCodeHash: hashKioskSecret(pairingCode), pairingExpiresAt, createdBy: actor.userId, createdAt: now, updatedAt: now })
      .returning();
    await auditInTransaction(tx, actor.audit, {
      action: "CREATE",
      resource: "settings",
      resourceId: created!._id,
      resourceName: name,
      changes: { after: { kitchenScreen: { name, locationId } }, summary: `Kitchen screen added: ${name}` },
    });
    return created!;
  });
  return { screen: viewOf(row), pairingCode, pairingExpiresAt };
}

/** A new pairing code for a screen not paired now (a code that lapsed, or a screen revoked to pair a new device). */
export async function issueKitchenScreenPairingCode(actor: RestaurantActor, id: string, options: { now?: Date } = {}): Promise<{ screen: KitchenScreenView; pairingCode: string; pairingExpiresAt: Date }> {
  const row = await requireScreen(actor.scope, id);
  if (row.tokenHash) throw new ConflictError("Revoke the paired screen before issuing a new pairing code");
  const now = options.now ?? new Date();
  const pairingCode = newKioskPairingCode();
  const pairingExpiresAt = kioskPairingExpiry(now);
  const updated = await withTransaction("restaurant.kitchenScreen.code", async (tx) => {
    const [changed] = await tx
      .update(rstKitchenScreens)
      .set({ pairingCodeHash: hashKioskSecret(pairingCode), pairingExpiresAt, updatedAt: now })
      .where(and(eq(rstKitchenScreens._id, row._id), isNull(rstKitchenScreens.tokenHash)))
      .returning();
    if (!changed) throw new ConflictError("Revoke the paired screen before issuing a new pairing code");
    await auditInTransaction(tx, actor.audit, {
      action: "UPDATE",
      resource: "settings",
      resourceId: row._id,
      resourceName: row.name,
      changes: { before: { kitchenScreen: { pairingReady: false } }, after: { kitchenScreen: { pairingReady: true } }, summary: `Kitchen screen pairing code: ${row.name}` },
    });
    return changed;
  });
  return { screen: viewOf(updated), pairingCode, pairingExpiresAt };
}

/** Unpairs a screen: its token and any pairing code stop working at once. One already revoked is answered as it is. */
export async function revokeKitchenScreen(actor: RestaurantActor, id: string, options: { now?: Date } = {}): Promise<KitchenScreenView> {
  const row = await requireScreen(actor.scope, id);
  if (stateOf(row) === "revoked") return viewOf(row);
  const now = options.now ?? new Date();
  const updated = await withTransaction("restaurant.kitchenScreen.revoke", async (tx) => {
    const [changed] = await tx
      .update(rstKitchenScreens)
      .set({ tokenHash: null, pairingCodeHash: null, pairingExpiresAt: null, revokedAt: now, updatedAt: now })
      .where(eq(rstKitchenScreens._id, row._id))
      .returning();
    await auditInTransaction(tx, actor.audit, {
      action: "UPDATE",
      resource: "settings",
      resourceId: row._id,
      resourceName: row.name,
      changes: { before: { kitchenScreen: { state: stateOf(row) } }, after: { kitchenScreen: { state: "revoked" } }, summary: `Kitchen screen revoked: ${row.name}` },
    });
    return changed!;
  });
  return viewOf(updated);
}

/**
 * Trades a pairing code for the screen's device token: the code is used up and the token's hash kept in one
 * conditional write, so a code used twice at once pairs once. Null for a code that is wrong, lapsed, used, or a screen
 * whose branch is switched off (the route answers all of these alike).
 */
export async function pairKitchenScreen(input: { code: unknown }, options: { now?: Date } = {}): Promise<{ token: string; screen: KitchenScreen } | null> {
  const code = normalizeKioskPairingCode(input.code);
  if (code.length !== KIOSK_PAIRING_CODE_LENGTH) return null;
  const now = options.now ?? new Date();
  const codeHash = hashKioskSecret(code);
  const token = newKioskDeviceToken();
  return withTransaction("restaurant.kitchenScreen.pair", async (tx) => {
    const [paired] = await tx
      .update(rstKitchenScreens)
      .set({ tokenHash: hashKioskSecret(token), pairingCodeHash: null, pairingExpiresAt: null, pairedAt: now, revokedAt: null, lastSeenAt: now, updatedAt: now })
      .where(and(eq(rstKitchenScreens.pairingCodeHash, codeHash), gt(rstKitchenScreens.pairingExpiresAt, now)))
      .returning({ id: rstKitchenScreens._id, name: rstKitchenScreens.name, locationId: rstKitchenScreens.locationId });
    if (!paired) return null;
    const [branch] = await tx.select({ isActive: locations.isActive }).from(locations).where(eq(locations._id, paired.locationId)).limit(1);
    // A branch switched off pairs nothing: the code's use rolls back with the refusal.
    if (!branch || branch.isActive === false) throw new NotFoundError("Kitchen screen");
    // No one is signed in at a pairing: the device is the Activity log's system actor, named in the entry.
    await auditInTransaction(tx, createSystemAuditContext(), {
      action: "UPDATE",
      resource: "settings",
      resourceId: paired.id,
      resourceName: paired.name,
      changes: { before: { kitchenScreen: { state: "waiting" } }, after: { kitchenScreen: { state: "paired" } }, summary: `Kitchen screen paired: ${paired.name}` },
      metadata: { screenId: paired.id, screenName: paired.name, locationId: paired.locationId },
    });
    return { token, screen: { id: paired.id, name: paired.name, locationId: paired.locationId } };
  }).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
}

/** The paired screen behind a device token, at an active branch; null for anything else. Notes when it was last seen, every few minutes. */
export async function authenticateKitchenScreen(token: string | null | undefined, options: { now?: Date } = {}): Promise<KitchenScreen | null> {
  if (!token || token.length < 32) return null;
  const [row] = await db
    .select({ id: rstKitchenScreens._id, name: rstKitchenScreens.name, locationId: rstKitchenScreens.locationId, lastSeenAt: rstKitchenScreens.lastSeenAt })
    .from(rstKitchenScreens)
    .innerJoin(locations, eq(locations._id, rstKitchenScreens.locationId))
    .where(and(eq(rstKitchenScreens.tokenHash, hashKioskSecret(token)), isNull(rstKitchenScreens.revokedAt), eq(locations.isActive, true)))
    .limit(1);
  if (!row) return null;
  const now = options.now ?? new Date();
  if (!row.lastSeenAt || now.getTime() - row.lastSeenAt.getTime() >= KITCHEN_SCREEN_SEEN_WRITE_MS) {
    const stale = new Date(now.getTime() - KITCHEN_SCREEN_SEEN_WRITE_MS);
    await db
      .update(rstKitchenScreens)
      .set({ lastSeenAt: now })
      .where(and(eq(rstKitchenScreens._id, row.id), or(isNull(rstKitchenScreens.lastSeenAt), lt(rstKitchenScreens.lastSeenAt, stale))));
  }
  return { id: row.id, name: row.name, locationId: row.locationId };
}

/**
 * A paired screen unpairs itself ("Unpair this screen"): the same end as a manager's revoke, made from the screen, so a
 * tablet handed on or put away stops working with no one signed in to revoke it. Its token stops working at once; a
 * manager issues a new pairing code for it later (a revoked screen takes one). A screen already revoked is answered as it is.
 */
export async function unpairKitchenScreen(screen: KitchenScreen, options: { now?: Date } = {}): Promise<void> {
  const now = options.now ?? new Date();
  await withTransaction("restaurant.kitchenScreen.unpair", async (tx) => {
    const [changed] = await tx
      .update(rstKitchenScreens)
      .set({ tokenHash: null, pairingCodeHash: null, pairingExpiresAt: null, revokedAt: now, updatedAt: now })
      .where(and(eq(rstKitchenScreens._id, screen.id), isNotNull(rstKitchenScreens.tokenHash)))
      .returning({ id: rstKitchenScreens._id });
    if (!changed) return;
    await auditInTransaction(tx, createSystemAuditContext(), {
      action: "UPDATE",
      resource: "settings",
      resourceId: screen.id,
      resourceName: screen.name,
      changes: { before: { kitchenScreen: { state: "paired" } }, after: { kitchenScreen: { state: "revoked" } }, summary: `Kitchen screen unpaired from the screen: ${screen.name}` },
      metadata: { screenId: screen.id, screenName: screen.name, locationId: screen.locationId },
    });
  });
}
