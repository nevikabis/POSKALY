import "server-only";

import { and, eq, isNull, lt, or } from "drizzle-orm";
import { NotFoundError } from "@/lib/api/errors";
import { findAuthSecretProblem, describeAuthSecretProblem } from "@/lib/auth/auth-secret";
import { getDb } from "@/lib/pg/client";
import { settings } from "@/lib/pg/schema";
import { resolveStorageCredentials } from "@/lib/settings/credentials";
import { readInstallLockFacts } from "@/lib/settings/install-lock";
import { updateSettings } from "@/lib/settings/settings-store";
import { SETTINGS_SINGLETON_KEY } from "@/lib/settings/settings-types";
import { databaseProblemOf } from "./database-problem";
import { installTokenProblem } from "./install-token";
import {
  INSTALL_CLAIM_LEASE_MS,
  isInstallLocked,
  meetsNodeVersionFloor,
  type DatabaseProblem,
} from "./payload";

/**
 * Install state and preflight. The lock is checked SERVER-SIDE on every
 * wizard API and on the page itself — a reachable post-install wizard is
 * the classic vulnerability of a self-hosted product, so the answer to a
 * locked call is a plain 404, not an explanation.
 */

export async function isInstalled(): Promise<boolean> {
  // The proxy's own two reads (an Owner, the install mark); neither creates the settings row.
  return isInstallLocked(await readInstallLockFacts());
}

/** 404 (not 403): a locked wizard should not even acknowledge it exists. */
export async function assertInstallable(): Promise<void> {
  if (await isInstalled()) {
    throw new NotFoundError("Not found");
  }
}

/** The install stamp; a settings row that is somehow missing is created (MongoDB's upsert). */
export async function markInstalled(): Promise<void> {
  await updateSettings({ installedAt: new Date() }, { validate: false });
}

/**
 * Take the wizard's one lease, atomically.
 *
 * `isInstalled()` is a read, so two requests arriving together both pass it
 * and both go on to create an owner — a several-hundred-millisecond window
 * (the password hash alone) on an UNAUTHENTICATED endpoint, which is long
 * enough to race deliberately. A single conditional UPDATE is atomic in
 * PostgreSQL: a second caller waits for the row the first is changing, then
 * checks the condition again against what the first wrote and matches
 * nothing. So exactly one caller flips the field from free to held and the
 * loser is turned away like any other post-install caller.
 *
 * The filter is `isInstallClaimFree` (payload.ts) as a query — keep the two
 * in step. The settings document must already exist: call `getSettings()`
 * first, or the update matches nothing and nobody can ever claim.
 */
export async function claimInstall(): Promise<boolean> {
  const expired = new Date(Date.now() - INSTALL_CLAIM_LEASE_MS);
  const claimed = await getDb()
    .update(settings)
    .set({ installClaimedAt: new Date() })
    .where(
      and(
        eq(settings.key, SETTINGS_SINGLETON_KEY),
        or(isNull(settings.installClaimedAt), lt(settings.installClaimedAt, expired)),
      ),
    )
    .returning({ _id: settings._id });
  return claimed.length > 0;
}

/**
 * Hand the lease back after a run that failed BEFORE the owner existed —
 * the wizard is still open in that case and the buyer must be able to fix
 * their password and try again immediately, not wait out the lease.
 */
export async function releaseInstallClaim(): Promise<void> {
  await getDb()
    .update(settings)
    .set({ installClaimedAt: null })
    .where(eq(settings.key, SETTINGS_SINGLETON_KEY));
}

/**
 * Whether `.env` alone already carries a usable S3 credential set, in which
 * case the wizard's storage step offers to leave the form empty instead of
 * making the buyer retype what they have already configured: with nothing in
 * the database, `resolveStorageCredentials` falls through to the env vars and
 * media keeps working. Passing `null` asks exactly that question — no stored
 * value, what survives?
 */
export function hasStorageEnvCredentials(): boolean {
  const env = resolveStorageCredentials(null);
  return Boolean(env.bucketName && env.accessKeyId && env.secretAccessKey);
}

interface InstallPreflight {
  nodeVersion: string;
  nodeOk: boolean;
  databaseOk: boolean;
  /** Why the database could not be read, for the wizard to name the fix; null when it could. */
  databaseProblem: DatabaseProblem | null;
  /** null = healthy; otherwise a human-readable problem the buyer must fix. */
  authSecretProblem: string | null;
  /** Same shape: INSTALL_TOKEN missing or too short. */
  installTokenProblem: string | null;
  /**
   * BETTER_AUTH_URL as the server sees it. The browser compares it, and its
   * own build-time NEXT_PUBLIC_APP_URL, against the address it is open on
   * (`findAppUrlProblem`) — only the browser knows that address for certain.
   */
  authUrl: string | null;
}

/**
 * Cheapest possible proof that this app can actually READ its database: a
 * row of the settings table. A server that is down, a wrong password or
 * database name, a user without read rights, and a database whose tables were
 * never made (`pnpm db:migrate` not run) all fail it, each with its own
 * problem. Null when the read worked.
 */
async function pingDatabase(): Promise<DatabaseProblem | null> {
  try {
    await getDb().select({ _id: settings._id }).from(settings).limit(1);
    return null;
  } catch (error) {
    return databaseProblemOf(error);
  }
}

export async function getInstallPreflight(): Promise<InstallPreflight> {
  const nodeVersion = process.version;
  const problem = findAuthSecretProblem(process.env.BETTER_AUTH_SECRET);
  const databaseProblem = await pingDatabase();
  return {
    nodeVersion,
    nodeOk: meetsNodeVersionFloor(nodeVersion),
    // A real round trip, not a constant. Connecting is not the same as
    // being able to read: a user without read rights, or a database the
    // migrations never ran on, connect and then refuse, and a green tick
    // there sends the buyer hunting in the wrong place.
    databaseOk: databaseProblem === null,
    databaseProblem,
    authSecretProblem: problem ? describeAuthSecretProblem(problem) : null,
    installTokenProblem: installTokenProblem(),
    authUrl: process.env.BETTER_AUTH_URL?.trim() || null,
  };
}
