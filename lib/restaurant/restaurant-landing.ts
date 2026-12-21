import { NAV_GROUPS, visibleNavGroups } from "@/lib/navigation/nav";

/**
 * Where `/restaurant` goes: the first page of the Restaurant menu this person may open, in the menu's order (the parent
 * entry is only the prefix of its pages and has none of its own), or null when they may open none. Reads the menu itself,
 * so a page added to it is a landing candidate with no second list to keep. Pure.
 */
export function restaurantLanding(permissions: readonly string[]): string | null {
  const entry = visibleNavGroups(permissions, NAV_GROUPS)
    .flatMap((group) => group.items)
    .find((item) => item.key === "restaurant");
  return entry?.items?.[0]?.href ?? null;
}
