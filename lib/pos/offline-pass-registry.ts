import "server-only";
import { and, eq, gt, lt, lte } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { posOfflinePasses } from "@/lib/pg/schema";
import { offlineSaleTime, OFFLINE_PASS_GRACE_MS, readOfflinePass, signOfflinePass } from "@/lib/pos/offline-pass";
import { MAX_OFFLINE_SESSION_HOURS } from "@/lib/pos/offline-session";

/**
 * The passes the server hands its tills (lib/pos/offline-pass.ts), kept for
 * as long as any of them can vouch for an offline sale.
 *
 * A pass says when the till last reached the server. Kept alone it could be
 * held back: a till that went on talking to the server could still date a
 * sale to just after an old pass. So each pass is written down as it is
 * issued, and a queued sale is believed only when no newer pass had gone to
 * its register before the sale's time, that is, when the till had not been
 * in touch with the server between its pass and the sale.
 */

/** The longest a pass can vouch for a sale, with a day to spare: older rows are of no use. */
const KEEP_MS = MAX_OFFLINE_SESSION_HOURS * 60 * 60 * 1000 + OFFLINE_PASS_GRACE_MS + 24 * 60 * 60 * 1000;

/** A fresh pass for `registerId` with `operatorId` at the till, written down as issued. */
export async function issueOfflinePass(registerId: string, operatorId: string, now: Date = new Date()): Promise<string> {
  await db.insert(posOfflinePasses).values({ registerId, operatorId, issuedAt: now });
  await db.delete(posOfflinePasses).where(and(eq(posOfflinePasses.registerId, registerId), lt(posOfflinePasses.issuedAt, new Date(now.getTime() - KEEP_MS))));
  return signOfflinePass(registerId, operatorId, now);
}

/**
 * When an offline sale, cash movement or drawer change at `registerId` was
 * taken, if its pass vouches for it: signed by this server for the register,
 * the time inside the window the pass opened, and no newer pass issued to the
 * register by then. Null otherwise, and the write is checked as an online one.
 */
export async function verifiedOfflineTime(params: {
  registerId: string;
  pass: unknown;
  claimedAt: unknown;
  now: Date;
  windowMs: number;
}): Promise<{ at: Date; operatorId: string } | null> {
  const pass = readOfflinePass(params.pass, params.registerId);
  if (!pass) return null;
  const at = offlineSaleTime(pass, params.claimedAt, params.now, params.windowMs);
  if (!at) return null;
  const [newer] = await db
    .select({ id: posOfflinePasses._id })
    .from(posOfflinePasses)
    .where(and(eq(posOfflinePasses.registerId, params.registerId), gt(posOfflinePasses.issuedAt, pass.issuedAt), lte(posOfflinePasses.issuedAt, at)))
    .limit(1);
  if (newer) return null;
  return { at, operatorId: pass.operatorId };
}
