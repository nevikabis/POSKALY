import { apiClient, ApiClientError } from "@/lib/api/client";
import { restaurantVersionOf } from "./restaurant-settings-version";

/**
 * A save of part of Settings → Restaurant from a page that is not the settings page (the Kitchen stations page's "Never to
 * the kitchen" and "Printing till"). The page read the section with its fingerprint (`_meta.sectionVersions`) and hands
 * it back, so the settings API refuses the save with a 409 when someone else changed the section since: a second admin's
 * change is never written over unseen. Answers with the section's new fingerprint, which the next save of the page hands
 * back (two cards on one page save one section).
 */
export async function saveRestaurantSection(data: Record<string, unknown>, version: string | null): Promise<string | null> {
  const saved = await apiClient.put<unknown>("/api/settings", {
    section: "restaurant",
    data,
    ...(version ? { expectedVersions: { restaurant: version } } : {}),
  });
  return restaurantVersionOf(saved);
}

/** Someone else changed the section since the page read it (the API's 409 `SETTINGS_CONFLICT`). */
export function isRestaurantSettingsConflict(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 409 && error.code === "SETTINGS_CONFLICT";
}
