import { createHmac, timingSafeEqual } from "node:crypto";
import { resolveOfflineSoldAt, OFFLINE_SOLD_AT_MAX_SKEW_MS } from "@/lib/sales/offline-sold-at";

/**
 * The offline pass: the server's word that a till was online, at a register,
 * with a given person at it, at a given time.
 *
 * An offline sale is replayed from the till's queue once the connection is
 * back. It used to be believed on the request alone (a provisional receipt
 * number in the body): a till that was online could claim to be offline,
 * backdate a sale, credit it to someone else and skip checks. Now a replay is
 * dated when it was taken, and recorded under the person who was at the till,
 * only when it carries a pass this server signed for that register and the
 * sale falls inside the offline window that pass opened (Settings → POS
 * "Offline hours"). Without that it is dated on arrival, under whoever sends it.
 *
 * The till is handed a fresh pass whenever it reaches the server while
 * online: with the offline snapshot (GET /api/pos/snapshot, every quarter of
 * an hour and on every reconnect) and whenever the person at the till changes
 * (GET/POST/DELETE /api/pos/operator). It queues each offline sale with the
 * newest one it holds. The server writes each pass down as it issues it, and
 * believes a queued sale only when no newer pass had gone to the register by
 * the sale's time (lib/pos/offline-pass-registry.ts).
 *
 * Being offline does not lower any check: a queued sale is held to the role
 * limits, the till's selling-below-zero setting, the open drawer and the
 * branch's product list exactly as a sale rung up online, and one that fails
 * them goes to the till's review list. The pass decides only its date and who
 * rang it up.
 */

/** Room for a till whose last pass is up to one snapshot refresh older than its last contact. */
export const OFFLINE_PASS_GRACE_MS = 60 * 60 * 1000;

const VERSION = "p1";

export interface OfflinePass {
  registerId: string;
  /** Who was at the till (the colleague switched in with their PIN, else the signed-in account). */
  operatorId: string;
  issuedAt: Date;
}

function signingKey(): string {
  const key = process.env.BETTER_AUTH_SECRET || process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (key) return key;
  // Production refuses to sign anyone in without a secret (lib/auth/auth-secret.ts); a
  // development machine or a test run without one still gets passes, keyed for itself.
  if (process.env.NODE_ENV === "production") throw new Error("No server secret to sign offline passes with (BETTER_AUTH_SECRET).");
  return "posify-development-offline-pass";
}

function signature(body: string): string {
  return createHmac("sha256", signingKey()).update(`posify:offline-pass:${body}`).digest("base64url");
}

/**
 * The signed pass for `registerId`, with `operatorId` at the till, at `now`. The routes hand
 * tills `issueOfflinePass` (lib/pos/offline-pass-registry.ts), which also writes the pass down.
 */
export function signOfflinePass(registerId: string, operatorId: string, now: Date = new Date()): string {
  const body = Buffer.from(JSON.stringify({ r: registerId, o: operatorId, i: now.getTime() })).toString("base64url");
  return `${VERSION}.${body}.${signature(body)}`;
}

/** The pass, when this server signed it for `registerId`; null for anything else. */
export function readOfflinePass(pass: unknown, registerId: string): OfflinePass | null {
  if (typeof pass !== "string" || pass.length > 512) return null;
  const [version, body, sent] = pass.split(".");
  if (version !== VERSION || !body || !sent) return null;
  const expected = Buffer.from(signature(body));
  const given = Buffer.from(sent);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let decoded: { r?: unknown; o?: unknown; i?: unknown };
  try {
    decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof decoded.r !== "string" || typeof decoded.o !== "string" || typeof decoded.i !== "number" || !Number.isFinite(decoded.i)) return null;
  if (decoded.r !== registerId) return null;
  return { registerId: decoded.r, operatorId: decoded.o, issuedAt: new Date(decoded.i) };
}

/**
 * When an offline sale was taken, if the pass vouches for it: the time the till
 * queued it (`soldAt`, bounded as lib/sales/offline-sold-at.ts does), no earlier
 * than the pass and no later than the offline window it opened. Null otherwise:
 * the sale is then not treated as offline at all.
 */
export function offlineSaleTime(pass: OfflinePass, soldAt: unknown, now: Date, windowMs: number): Date | null {
  const at = resolveOfflineSoldAt(soldAt, now);
  if (!at) return null;
  const issued = pass.issuedAt.getTime();
  if (issued - now.getTime() > OFFLINE_SOLD_AT_MAX_SKEW_MS) return null;
  if (at.getTime() < issued - OFFLINE_SOLD_AT_MAX_SKEW_MS) return null;
  if (at.getTime() > issued + windowMs + OFFLINE_PASS_GRACE_MS) return null;
  return at;
}
