/** BT port wave 0: the keys a settings save may never carry; the type is locked once installed. */
const LOCKED_KEYS: ReadonlySet<string> = new Set(["businessType", "business_type", "businessTypeLockedAt", "business_type_locked_at"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a settings PUT names the business type: as its section, a section's key, or a key inside a section. */
export function mentionsBusinessType(section: unknown, data: unknown): boolean {
  if (typeof section === "string" && LOCKED_KEYS.has(section)) return true;
  if (!isRecord(data)) return false;
  for (const [key, value] of Object.entries(data)) {
    if (LOCKED_KEYS.has(key)) return true;
    if (isRecord(value) && Object.keys(value).some((inner) => LOCKED_KEYS.has(inner))) return true;
  }
  return false;
}

/**
 * Posmic D-854: a settings PUT never writes the restaurant's catering add-on (`restaurant.catering`), which only the Owner's
 * switch writes (lib/business-type/addons.ts): the key is taken out of the save, in place, so the stored value stays.
 */
export function dropCateringAddon(section: unknown, data: unknown): void {
  const restaurant = section === "restaurant" ? data : isRecord(data) ? data.restaurant : undefined;
  if (isRecord(restaurant) && Object.hasOwn(restaurant, "catering")) delete restaurant.catering;
}
