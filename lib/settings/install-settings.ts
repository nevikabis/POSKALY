import "server-only";

import type { InstallPayload } from "@/lib/install/payload";
import { STORAGE_CREDENTIAL_BLOCKS } from "@/lib/settings/credentials";
import { ensureSettingsRow, updateSettings } from "@/lib/settings/settings-store";

/**
 * The settings half of POST /api/install/complete: the document made sure of
 * before the install lease is claimed on it, then the wizard's answers
 * written into it.
 */

/** Creates the settings row on a brand-new database. */
export async function ensureSettingsDocument(): Promise<void> {
  await ensureSettingsRow();
}

/** The storage step's draft as settings paths, into the chosen provider's block. */
function storageUpdates(storage: InstallPayload["storage"]): Record<string, string> {
  if (!storage) return {};
  const { provider, ...credentials } = storage;
  const block = STORAGE_CREDENTIAL_BLOCKS[provider];
  const updates: Record<string, string> = { "storage.provider": provider };
  for (const [field, value] of Object.entries(credentials)) {
    if (typeof value === "string" && value.trim() !== "") {
      updates[`storage.${block}.${field}`] = value;
    }
  }
  return updates;
}

/** The business step (name, email, language, currency, time zone, tax) and the storage step, saved. */
export async function applyInstallSettings(payload: InstallPayload): Promise<void> {
  const supported =
    payload.business.language === "en" ? ["en"] : ["en", payload.business.language];
  // As MongoDB's `updateOne` wrote them: cast, without the schema's checks.
  await updateSettings(
    {
      "general.storeName": payload.business.name,
      "general.storeEmail": payload.business.email || payload.admin.email,
      "general.defaultLanguage": payload.business.language,
      "general.supportedLanguages": supported,
      "general.defaultCurrency": payload.business.currency,
      "general.timezone": payload.business.timezone,
      "general.pricesIncludeTax": payload.business.pricesIncludeTax,
      ...storageUpdates(payload.storage),
    },
    { validate: false },
  );
}
