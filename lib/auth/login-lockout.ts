/**
 * Account lockout after repeated failed sign-ins.
 *
 * Admin → Settings → Security exposes "Max login attempts" and "Lockout
 * duration". Both were stored and rendered but read by nothing, so a merchant
 * could configure a lockout and have none: the only brute-force defence was
 * Better Auth's per-IP request rate limit, which is a different control with a
 * different shape. This module is what makes those two fields mean something.
 *
 * **The counter is keyed on email *and* client IP.** Locking on the email alone
 * is the textbook design and it hands anyone who knows the owner's address a
 * denial of service: fail five sign-ins every fifteen minutes and the store
 * owner never gets back in. Scoping to the IP as well stops the attack this
 * control exists to stop — one host grinding one account — without giving a
 * stranger a lever on someone else's login. The distributed case, many hosts or
 * many accounts, is covered by the shared rate limits in `lib/auth.ts`
 * (`/sign-in/email`: 8 per minute, database-backed so every instance shares one
 * budget).
 *
 * Every failed sign-in counts the same way whether or not the address belongs
 * to a real account — Better Auth answers 401 for both — so the lockout reveals
 * nothing about which emails are registered.
 */

import "server-only";

import { and, eq, gt, sql } from "drizzle-orm";
import {
  ATTEMPTS_WARNING_THRESHOLD,
  DEFAULT_LOCKOUT_MINUTES,
  DEFAULT_MAX_LOGIN_ATTEMPTS,
  MAX_LOCKOUT_MINUTES,
  MAX_LOGIN_ATTEMPTS,
  MIN_LOCKOUT_MINUTES,
} from "@/lib/security-limits";
import { getDb } from "@/lib/pg/client";
import { loginAttempts } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * A record a day past its last change is gone, as MongoDB's TTL index removed
 * it: its failures no longer count, whether or not the cleanup job
 * (lib/cron) has deleted the row yet.
 */
const RECORD_LIFETIME_MS = 24 * 60 * 60 * 1000;

const staleBefore = (now: number) => new Date(now - RECORD_LIFETIME_MS);

type LockoutPolicy = {
  /** Failures allowed before the lock applies. `0` disables lockout entirely. */
  maxAttempts: number;
  lockoutMinutes: number;
};

export type LockoutState = {
  locked: boolean;
  /** Seconds until the lock lifts; `0` when not locked. */
  retryAfterSeconds: number;
  /**
   * Failures left before the lock applies. `null` when there is nothing useful
   * to say — lockout disabled, already locked, or still far from the limit.
   */
  attemptsRemaining: number | null;
};

export const DEFAULT_LOCKOUT_POLICY: LockoutPolicy = {
  maxAttempts: DEFAULT_MAX_LOGIN_ATTEMPTS,
  lockoutMinutes: DEFAULT_LOCKOUT_MINUTES,
};

const UNLOCKED: LockoutState = {
  locked: false,
  retryAfterSeconds: 0,
  attemptsRemaining: null,
};

/**
 * Clamp the admin-supplied numbers into a range that can actually be enforced.
 *
 * The settings API accepts any number for these two fields, and the naive
 * comparison is catastrophic at the bottom of the range: with `maxAttempts: 0`
 * the very first failure satisfies `attempts >= max` and every account in the
 * store locks on its first typo. So a value below one is read as "lockout
 * switched off" — the only reading that is both safe and useful, since the
 * settings screen offers no separate toggle. A missing or unparseable value
 * falls back to the schema default rather than to "off".
 */
export function normalizeLockoutPolicy(
  security:
    | { maxLoginAttempts?: unknown; lockoutDurationMinutes?: unknown }
    | undefined
    | null,
): LockoutPolicy {
  const rawAttempts = Number(security?.maxLoginAttempts);
  const maxAttempts = !Number.isFinite(rawAttempts)
    ? DEFAULT_LOCKOUT_POLICY.maxAttempts
    : rawAttempts < 1
      ? 0
      : Math.min(MAX_LOGIN_ATTEMPTS, Math.floor(rawAttempts));

  const rawMinutes = Number(security?.lockoutDurationMinutes);
  const lockoutMinutes = Number.isFinite(rawMinutes)
    ? Math.min(
        MAX_LOCKOUT_MINUTES,
        Math.max(MIN_LOCKOUT_MINUTES, Math.floor(rawMinutes)),
      )
    : DEFAULT_LOCKOUT_POLICY.lockoutMinutes;

  return { maxAttempts, lockoutMinutes };
}

/** The message shown to someone who is locked out. */
export function describeLockout(state: LockoutState): string {
  const minutes = Math.max(1, Math.ceil(state.retryAfterSeconds / 60));
  return `Too many failed sign-in attempts. Try again in ${minutes} minute${
    minutes === 1 ? "" : "s"
  }.`;
}

/**
 * `<email>|<ip>`. The separator assumes the address contains no `|` — RFC 5321
 * permits one inside a quoted local part, but no mail system in practice issues
 * such an address, and the only consequence would be an admin's unlock clearing
 * one neighbouring record.
 */
function identifierFor(email: string, ip: string): string {
  return `${email.trim().toLowerCase()}|${ip.trim() || "unknown"}`;
}

async function resolveLockoutPolicy(): Promise<LockoutPolicy> {
  const settings = await getSettingsLean();
  return normalizeLockoutPolicy(settings.security);
}


function remainingLock(lockedUntil: unknown): LockoutState {
  if (!lockedUntil) return UNLOCKED;
  const expiresAt = new Date(lockedUntil as string | Date).getTime();
  if (!Number.isFinite(expiresAt)) return UNLOCKED;

  const remainingMs = expiresAt - Date.now();
  if (remainingMs <= 0) return UNLOCKED;
  return {
    locked: true,
    retryAfterSeconds: Math.ceil(remainingMs / 1000),
    attemptsRemaining: 0,
  };
}

/** Whether this email/IP pair is currently locked out. */
export async function getLoginLockout(
  email: string,
  ip: string,
): Promise<LockoutState> {
  const policy = await resolveLockoutPolicy();
  if (policy.maxAttempts < 1) return UNLOCKED;

  const [record] = await getDb()
    .select({ lockedUntil: loginAttempts.lockedUntil })
    .from(loginAttempts)
    .where(and(eq(loginAttempts.identifier, identifierFor(email, ip)), gt(loginAttempts.updatedAt, staleBefore(Date.now()))))
    .limit(1);

  return remainingLock(record?.lockedUntil);
}

/**
 * Count one failed sign-in, returning the lock it may have just triggered.
 *
 * The increment is one atomic upsert rather than a read-modify-write: two
 * wrong passwords arriving together must both be counted, and two first-ever
 * failures for the same identifier both land on the one row. A record past
 * its day starts over, as a new one would have.
 */
export async function recordFailedLogin(
  email: string,
  ip: string,
): Promise<LockoutState> {
  const policy = await resolveLockoutPolicy();
  if (policy.maxAttempts < 1) return UNLOCKED;

  const identifier = identifierFor(email, ip);
  const now = Date.now();
  const at = new Date(now);
  const stale = sql`${loginAttempts.updatedAt} <= ${staleBefore(now)}`;

  const [record] = await getDb()
    .insert(loginAttempts)
    .values({ identifier, attempts: 1, lastAttempt: at, createdAt: at, updatedAt: at })
    .onConflictDoUpdate({
      target: loginAttempts.identifier,
      set: {
        attempts: sql`case when ${stale} then 1 else ${loginAttempts.attempts} + 1 end`,
        lockedUntil: sql`case when ${stale} then null else ${loginAttempts.lockedUntil} end`,
        createdAt: sql`case when ${stale} then ${at} else ${loginAttempts.createdAt} end`,
        lastAttempt: at,
        updatedAt: at,
      },
    })
    .returning({ attempts: loginAttempts.attempts });

  const attempts = record?.attempts ?? 0;
  if (attempts < policy.maxAttempts) {
    const remaining = policy.maxAttempts - attempts;
    return {
      locked: false,
      retryAfterSeconds: 0,
      // Only once it is close enough to be worth saying. Far from the limit the
      // number is noise, and it is the near miss people need warning about.
      attemptsRemaining:
        remaining <= ATTEMPTS_WARNING_THRESHOLD ? remaining : null,
    };
  }

  // The counter resets alongside the lock so the next window opens with a full
  // budget — otherwise one failure after the lock expires would re-lock it, and
  // the account would never recover.
  await getDb()
    .update(loginAttempts)
    .set({ attempts: 0, lockedUntil: new Date(now + policy.lockoutMinutes * 60_000) })
    .where(eq(loginAttempts.identifier, identifier));

  return {
    locked: true,
    retryAfterSeconds: policy.lockoutMinutes * 60,
    attemptsRemaining: 0,
  };
}

/** Forget this pair's failures. Called on every successful sign-in. */
export async function clearLoginLockout(
  email: string,
  ip: string,
): Promise<void> {
  await getDb().delete(loginAttempts).where(eq(loginAttempts.identifier, identifierFor(email, ip)));
}

/**
 * Lift every lock on an address, whichever host earned them.
 *
 * Without this the only way out of a lockout was to wait, which is fine for an
 * attacker and miserable for the merchant who mistyped their own password from
 * the shop floor. Admin-only, and it clears rather than shortens: a half-lifted
 * lock is a worse thing to explain than a cleared one.
 *
 * Matched as a prefix rather than a pattern: an address can never be read as
 * one.
 */
export async function clearLockoutsForEmail(email: string): Promise<number> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return 0;

  const deleted = await getDb()
    .delete(loginAttempts)
    .where(sql`starts_with(${loginAttempts.identifier}, ${`${normalized}|`})`)
    .returning({ id: loginAttempts._id });
  return deleted.length;
}

/** Which hosts currently hold a live lock on this address. */
export async function listActiveLockouts(
  email: string,
): Promise<Array<{ ip: string; retryAfterSeconds: number }>> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return [];

  const records = await getDb()
    .select({ identifier: loginAttempts.identifier, lockedUntil: loginAttempts.lockedUntil })
    .from(loginAttempts)
    .where(and(sql`starts_with(${loginAttempts.identifier}, ${`${normalized}|`})`, gt(loginAttempts.updatedAt, staleBefore(Date.now()))));

  return records
    .map((record) => ({
      ip: record.identifier.slice(normalized.length + 1),
      state: remainingLock(record.lockedUntil),
    }))
    .filter((entry) => entry.state.locked)
    .map((entry) => ({
      ip: entry.ip,
      retryAfterSeconds: entry.state.retryAfterSeconds,
    }));
}
