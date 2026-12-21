import "server-only";
import { isValidId } from "@/lib/ids";

import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { phoneOtps } from "@/lib/pg/schema";

/**
 * G8: what a texted code is for. "recovery" resets a forgotten password;
 * "verify" proves a number before it may be used for recovery.
 */
export const PHONE_OTP_PURPOSES = ["recovery", "verify"] as const;
export type PhoneOtpPurpose = (typeof PHONE_OTP_PURPOSES)[number];

/**
 * G8: six-digit codes texted to a phone — to prove a number, and to recover a
 * password. One live code per number and purpose; a new one replaces it.
 *
 * - 10 minutes, single use, spent atomically (two requests racing with one
 *   code cannot both pass).
 * - 5 wrong tries and the code is dead; at most 3 codes an hour, one a
 *   minute. So at most 15 guesses an hour at a million possibilities.
 * - Only an HMAC of the code is stored, keyed with the server's secret.
 */

export const PHONE_CODE_LIFETIME_MS = 10 * 60 * 1000;
export const PHONE_CODE_MAX_ATTEMPTS = 5;
export const PHONE_CODE_RESEND_AFTER_MS = 60 * 1000;
export const PHONE_CODES_PER_HOUR = 3;

function signingKey(): string {
  const key = process.env.BETTER_AUTH_SECRET || process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!key) throw new Error("No server secret to key texted codes with (BETTER_AUTH_SECRET).");
  return key;
}

function hashCode(phone: string, purpose: PhoneOtpPurpose, code: string): string {
  return createHmac("sha256", signingKey()).update(`phone-otp:${purpose}:${phone}:${code}`).digest("hex");
}

/** Where each script's zero sits; the nine after it follow in order. */
const ZERO_CODE_POINTS = [0x0660, 0x06f0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6, 0x0c66, 0x0ce6, 0x0d66, 0x0e50, 0x0ed0, 0x1040, 0xff10];

/**
 * A code as typed: spaces and dashes dropped, and digits from other scripts
 * (Arabic-Indic ٤, Bengali ৪, Devanagari ४, full-width ４…) read as 0–9,
 * since a phone keyboard in those languages types them.
 */
export function normalizeTypedCode(raw: string): string {
  let out = "";
  for (const char of raw.replace(/[\s-]/g, "")) {
    const cp = char.codePointAt(0)!;
    const zero = ZERO_CODE_POINTS.find((start) => cp >= start && cp <= start + 9);
    out += zero === undefined ? char : String(cp - zero);
  }
  return out;
}

export type IssueResult =
  | { status: "issued"; code: string }
  /** One a minute: the last one is on its way. */
  | { status: "too_soon"; retryAfterMs: number }
  /** Three an hour. */
  | { status: "too_many" };

export async function issuePhoneCode(params: {
  phone: string;
  purpose: PhoneOtpPurpose;
  userId?: string;
  ip?: string | null;
  now?: Date;
}): Promise<IssueResult> {
  const now = params.now ?? new Date();
  const db = getDb();
  const recent = await db
    .select({ createdAt: phoneOtps.createdAt })
    .from(phoneOtps)
    .where(
      and(
        eq(phoneOtps.phone, params.phone),
        eq(phoneOtps.purpose, params.purpose),
        gt(phoneOtps.createdAt, new Date(now.getTime() - 60 * 60 * 1000)),
      ),
    )
    .orderBy(desc(phoneOtps.createdAt));
  if (recent.length >= PHONE_CODES_PER_HOUR) return { status: "too_many" };
  const last = recent[0];
  if (last && now.getTime() - new Date(last.createdAt).getTime() < PHONE_CODE_RESEND_AFTER_MS) {
    return { status: "too_soon", retryAfterMs: PHONE_CODE_RESEND_AFTER_MS - (now.getTime() - new Date(last.createdAt).getTime()) };
  }

  // The earlier code stops working: only the newest one in the inbox counts.
  await db
    .update(phoneOtps)
    .set({ consumedAt: now })
    .where(and(eq(phoneOtps.phone, params.phone), eq(phoneOtps.purpose, params.purpose), isNull(phoneOtps.consumedAt)));
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.insert(phoneOtps).values({
    phone: params.phone,
    purpose: params.purpose,
    ...(params.userId && isValidId(params.userId) ? { userId: params.userId } : {}),
    codeHash: hashCode(params.phone, params.purpose, code),
    maxAttempts: PHONE_CODE_MAX_ATTEMPTS,
    expiresAt: new Date(now.getTime() + PHONE_CODE_LIFETIME_MS),
    ...(params.ip ? { ip: params.ip.slice(0, 64) } : {}),
    createdAt: now,
    updatedAt: now,
  });
  return { status: "issued", code };
}

/**
 * Spend the live code of this number if `typed` is it. Every try counts
 * against the code, right or wrong; the answer never says which part was
 * wrong (no code, an old code, a wrong code, too many tries).
 */
export async function verifyPhoneCode(params: {
  phone: string;
  purpose: PhoneOtpPurpose;
  code: string;
  now?: Date;
}): Promise<{ ok: true; userId?: string } | { ok: false }> {
  const now = params.now ?? new Date();
  const typed = normalizeTypedCode(params.code);
  if (!/^\d{6}$/.test(typed)) return { ok: false };

  const db = getDb();
  // The newest live code takes the try, in one statement: two requests racing
  // with one code are counted one after the other, and the second sees the first.
  const live = and(
    eq(phoneOtps.phone, params.phone),
    eq(phoneOtps.purpose, params.purpose),
    isNull(phoneOtps.consumedAt),
    gt(phoneOtps.expiresAt, now),
    lt(phoneOtps.attempts, phoneOtps.maxAttempts),
  );
  const [counted] = await db
    .update(phoneOtps)
    .set({ attempts: sql`${phoneOtps.attempts} + 1` })
    .where(
      and(
        eq(
          phoneOtps._id,
          sql`(${db.select({ id: phoneOtps._id }).from(phoneOtps).where(live).orderBy(desc(phoneOtps.createdAt)).limit(1)})`,
        ),
        live,
      ),
    )
    .returning({ _id: phoneOtps._id, codeHash: phoneOtps.codeHash, userId: phoneOtps.userId });
  if (!counted) return { ok: false };

  const expected = Buffer.from(counted.codeHash, "hex");
  const given = Buffer.from(hashCode(params.phone, params.purpose, typed), "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false };

  const spent = await db
    .update(phoneOtps)
    .set({ consumedAt: now })
    .where(and(eq(phoneOtps._id, counted._id), isNull(phoneOtps.consumedAt)))
    .returning({ _id: phoneOtps._id });
  if (spent.length !== 1) return { ok: false };
  return { ok: true, ...(counted.userId ? { userId: counted.userId } : {}) };
}
