import "server-only";

import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { settings, users } from "@/lib/pg/schema";
import { SETTINGS_SINGLETON_KEY } from "@/lib/settings/settings-types";

/** The two signals of the install lock (`isInstallLocked`, lib/install/payload.ts). */
export interface InstallLockFacts {
  /** An Owner account exists. */
  ownerExists: boolean;
  /** When the install was marked done, if it was. */
  installedAt: Date | null;
}

/**
 * Whether an Owner exists, and when the install was marked done: two narrow
 * reads, not `getSettings()`, which creates the settings row. The proxy asks
 * on every page request until the app is set up.
 */
export async function readInstallLockFacts(): Promise<InstallLockFacts> {
  const db = getDb();
  const [owners, rows] = await Promise.all([
    db.select({ id: users.id }).from(users).where(eq(users.isOwner, true)).limit(1),
    db
      .select({ installedAt: settings.installedAt })
      .from(settings)
      .where(eq(settings.key, SETTINGS_SINGLETON_KEY))
      .limit(1),
  ]);
  return { ownerExists: owners.length > 0, installedAt: rows[0]?.installedAt ?? null };
}
