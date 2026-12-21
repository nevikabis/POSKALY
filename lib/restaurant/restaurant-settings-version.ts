import { isRecord } from "@/lib/utils";

/**
 * The Restaurant section's fingerprint in a settings payload (`GET`/`PUT /api/settings`, the settings layout's seed): what
 * `_meta.sectionVersions` holds for it, or null when the payload carries none (a role that may not read the section).
 * Pure: the Kitchen stations page's loader reads it on the server and its cards read the save's answer.
 */
export function restaurantVersionOf(settings: unknown): string | null {
  const meta = isRecord(settings) && isRecord(settings._meta) ? settings._meta : null;
  const versions = meta && isRecord(meta.sectionVersions) ? meta.sectionVersions : null;
  return typeof versions?.restaurant === "string" ? versions.restaurant : null;
}
