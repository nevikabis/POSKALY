/**
 * Posmic D-854, D-855 (client-safe): an add-on the Owner switches on and off (a restaurant's catering), and where its switch
 * lives. Posify has no plans or support exceptions, so `byPlan` and `blocked` are always false; they are kept so the switch
 * reads as posmic's.
 */
export interface BusinessAddon {
  /** The add-on (today `catering`, a restaurant's). */
  key: string;
  /** English; the page names it in its reader's language. */
  name: string;
  /** The Owner switched it on. */
  chosen: boolean;
  /** On now. */
  on: boolean;
  byPlan: boolean;
  blocked: boolean;
}

/** The add-ons the page names in its own words (`businessType.addons.<key>`); another key shows the English. */
export const NAMED_ADDONS = ["catering"] as const;

/** Whether the Owner may flip an add-on's switch (pure). */
export function addonSwitchable(addon: Pick<BusinessAddon, "byPlan" | "blocked">): boolean {
  return !addon.byPlan && !addon.blocked;
}

/**
 * Where the Owner switches an add-on on and off: its own settings page (Settings → Catering, which opens Catering → Settings
 * while catering is on and shows the switch while it is off).
 */
export const ADDON_SWITCH_PAGES: Readonly<Record<string, string>> = { catering: "/settings/catering" };

/** The add-on's switch page, or null for a key that is not an add-on (pure). */
export function addonSwitchPageOf(key: string | null | undefined): string | null {
  return key && Object.hasOwn(ADDON_SWITCH_PAGES, key) ? ADDON_SWITCH_PAGES[key]! : null;
}
