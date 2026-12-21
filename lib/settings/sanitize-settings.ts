import "server-only";

import { getSettings } from "@/lib/settings/settings-store";
import { minimizeSettings } from "@/lib/settings/settings-schema";
import { getCredentialEnvSources, maskSecretHint } from "@/lib/settings/credentials";
import { DEMO_MODE_MESSAGE, isDemoModeEnabled } from "@/lib/demo-mode";
import {
  CREDENTIAL_FIELD_PATHS,
  deleteCredentialPath,
  readCredentialPath,
  type CredentialMetaMap,
} from "@/lib/settings/credential-fields";
import { readableSettingsSections, SETTINGS_SECTION_KEYS } from "@/lib/settings/section-registry";
import type { BooksSettingsLocks } from "@/lib/settings/sections/general";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { storeCreditExpiryDaysOf } from "@/lib/settings/sections/tenders";
import { booksSettingsLocks } from "@/lib/accounting/accounting-settings";
import { computeSectionVersions } from "@/lib/settings/section-versions";
import { isPlainObject } from "@/lib/utils";
import { isSmsReady } from "@/lib/sms/sms-verification";

/**
 * Strip credentials from a Settings document and attach the `_meta` block the
 * settings UI relies on (masked previews + "is set" flags, env-source hints,
 * section fingerprints, demo mode).
 *
 * Shared by the `GET /api/settings` handler and the server-side settings
 * layout so both emit an identical payload — the layout can seed the client
 * store without a follow-up client fetch. Credential values never leave the
 * server: only presence flags and non-reversible masked previews are surfaced.
 */
export function sanitizeSettings(settings: unknown): Record<string, unknown> {
  if (typeof settings !== "object" || settings === null) return {};
  // Demo instances ship a publicly known login, so masked previews of real
  // secrets must never be served there — only the boolean "set" flags.
  const revealHints = !isDemoModeEnabled();
  const secretHint = (value: unknown): string | undefined =>
    revealHints ? maskSecretHint(value as string) : undefined;
  const doc = settings as {
    toObject?: (options?: { flattenMaps?: boolean }) => Record<string, unknown>;
  } & Record<string, unknown>;
  // A deep copy (the settings read is shared by the whole request), without
  // the empty blocks a Mongoose document's `toObject()` dropped too.
  // Maps flattened to plain objects: a Mongoose Map serialises to `{}`, and
  // the next save of the form would write that emptiness over what was stored.
  const safe = doc.toObject ? doc.toObject({ flattenMaps: true }) : minimizeSettings(structuredClone({ ...doc }));
  // N1: read before the credentials are stripped; the fingerprint never leaves.
  const smsReady = isSmsReady(safe as Parameters<typeof isSmsReady>[0]);
  // Every section a user can write is an object on the wire; the registry is
  // the one list of them.
  const objectSections = SETTINGS_SECTION_KEYS;

  // Old/corrupted records may contain null for sections that the UI expects as objects.
  for (const section of objectSections) {
    if (!isPlainObject(safe[section])) {
      safe[section] = {};
    }
  }

  // G16: the store credit expiry is Settings → Payments'. One saved on Loyalty
  // before shows there, and Payments' next save writes it as its own.
  const tenders = safe.tenders as Record<string, unknown>;
  tenders.storeCreditExpiryDays = storeCreditExpiryDaysOf(safe);
  delete (safe.loyalty as Record<string, unknown>).storeCreditExpiryDays;

  // The earn rate is a share of value (2026-10-19): one saved as points per unit
  // shows as the share it gives back, and the next Loyalty save writes it so.
  const loyalty = safe.loyalty as Record<string, unknown>;
  loyalty.earnPercent = normalizeLoyaltySettings(loyalty).earnPercent;

  // Every credential is replaced by a masked preview keyed on its dot-path, so
  // the UI can confirm which value is stored without receiving it.
  const credentials: CredentialMetaMap = {};
  for (const path of CREDENTIAL_FIELD_PATHS) {
    const value = readCredentialPath(safe, path);
    const isSet = typeof value === "string" && value.trim() !== "";
    const hint = isSet ? secretHint(value) : undefined;
    credentials[path] = hint ? { set: true, hint } : { set: isSet };
  }

  for (const path of CREDENTIAL_FIELD_PATHS) {
    deleteCredentialPath(safe, path);
  }

  const security = safe.security;
  if (isPlainObject(security)) {
    delete security.smtpVerificationFingerprint;
  }
  if (isPlainObject(safe.sms)) {
    delete safe.sms.verificationFingerprint;
  }
  // Machinery, not configuration.
  delete safe.installClaimedAt;
  delete safe.sectionRevisions;

  safe._meta = {
    credentials,
    // What the form will hand back on save so a stale copy is refused
    // (lib/settings/section-versions.ts). Computed after the secrets are
    // stripped, so the fingerprint is of exactly what the browser sees.
    sectionVersions: computeSectionVersions(safe, objectSections),
    demoMode: {
      enabled: isDemoModeEnabled(),
      message: DEMO_MODE_MESSAGE,
    },
    // Per-field flags reporting whether a `.env` fallback value is present.
    // Drives the read-only "Set via environment" hint in the UI.
    envSources: getCredentialEnvSources(),
    // N1: SMS on, a sender, and a test sent through exactly that sender.
    smsReady,
  };
  return safe;
}

/**
 * What the settings form is handed — `GET /api/settings`, the PUT's answer
 * and the settings layout: `sanitizeSettings` cut to the sections this
 * account reads (`readableSettingsSections`; the others arrive empty, with no
 * credential flags or fingerprints), plus the currency and time zone the
 * books have fixed. A failed read of those locks shows nothing locked; the
 * save still refuses (`assertBooksSettingsChange`).
 */
export async function sanitizeSettingsFor(
  settings: unknown,
  permissions: readonly string[],
): Promise<Record<string, unknown>> {
  const safe = sanitizeSettings(settings);
  const readable = new Set<string>(readableSettingsSections(permissions));
  for (const section of SETTINGS_SECTION_KEYS) {
    if (!readable.has(section)) safe[section] = {};
  }
  const meta = safe._meta as {
    credentials: CredentialMetaMap;
    sectionVersions: Record<string, string>;
    booksLocks?: BooksSettingsLocks;
  };
  meta.credentials = Object.fromEntries(
    Object.entries(meta.credentials).filter(([path]) => readable.has(path.split(".")[0]!)),
  );
  meta.sectionVersions = Object.fromEntries(
    Object.entries(meta.sectionVersions).filter(([section]) => readable.has(section)),
  );
  try {
    meta.booksLocks = await booksSettingsLocks(safe.general as Parameters<typeof booksSettingsLocks>[0]);
  } catch {
    meta.booksLocks = {};
  }
  return safe;
}

/**
 * Server-side settings loader for the settings layout. Returns the exact
 * same shape the client would otherwise fetch from `GET /api/settings`
 * (`sanitizeSettingsFor`), JSON-normalized (Dates → ISO strings, ObjectIds →
 * strings) so it is safe to pass as a Server → Client component prop.
 *
 * Returns null on any failure so the client store can fall back to its own
 * fetch instead of rendering an error.
 */
export async function getSanitizedSettings(
  permissions: readonly string[],
): Promise<Record<string, unknown> | null> {
  try {
    const settings = await getSettings();
    return JSON.parse(JSON.stringify(await sanitizeSettingsFor(settings, permissions))) as Record<
      string,
      unknown
    >;
  } catch {
    return null;
  }
}
