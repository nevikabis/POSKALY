import { revalidateTag } from "next/cache";
import { bumpSettingsGeneration } from "@/lib/settings/settings-generation";

/**
 * The tags `unstable_cache` readers in lib/ hang their entries on, and the
 * writers that expire them. `next/cache` is imported here and in the cached
 * getters only (eslint enforces it): a route that saves settings calls
 * `invalidateSettingsCache()`, never `revalidateTag` itself.
 */
export const CACHE_TAGS = {
  settings: "settings",
} as const;

/**
 * After any settings write: the public payload and the locale routing re-read.
 * Expired outright rather than marked stale: under the "max" profile the next
 * read is served the old copy while it refreshes, and the next read is the
 * saver's own (the settings form refetches the public payload on save), so a
 * renamed business kept its old name in the header. The proxy's own copy is
 * dropped too (lib/settings/settings-generation.ts) — first, so a
 * `revalidateTag` that throws outside a request (the install route catches
 * it) still leaves the proxy re-reading.
 */
export function invalidateSettingsCache(): void {
  bumpSettingsGeneration();
  revalidateTag(CACHE_TAGS.settings, { expire: 0 });
}
