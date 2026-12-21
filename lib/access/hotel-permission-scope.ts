import { PERMISSION_GROUPS } from "@/config/permissions.config";

/**
 * posify-cloud (D-845, owner's request after the analysis of `/seaview-hotel/staff/roles`): the permissions a hotel shop
 * (its type's feature `hotel.pms`) is not shown in Staff → Roles, and is not asked to add in "New permissions to review".
 * Client-safe and pure: the roles screen reads the shell's features and modules, the notice the entitlements seam.
 *
 * Two kinds:
 * - another business's work, never a hotel's: job cards, queue tickets and installments (closed to a hotel, D-810), a
 *   clinic's, a gym's and a laundry's own keys, digital goods, rentals, subscriptions, the B2B portal, a trade-in, a
 *   weighed line's tare, a wholesale order's minimum and warranty claims (off for a hotel, D-810);
 * - work a hotel may add, shown only while it is on: the restaurant (its module), catering (its module), appointments
 *   (a spa), memberships, quotations, sales orders (and their picks), gift cards, loyalty and the kiosk (D-810's
 *   `typeDefaultOff`), each with its settings key.
 *
 * Only the screen and the notice: a role keeps every key it holds, a save carries a hidden key through untouched, and
 * every other type's roles are as before.
 */
const NEVER_GROUPS = ["jobs", "queue", "installments", "clinic", "gym", "laundry", "digital", "rentals", "subscriptions", "b2b"] as const;
const NEVER_KEYS = ["pos.trade_in", "pos.tare_override", "sales.moq_override", "inventory.warranty"] as const;

/** What a hotel may switch on, and the keys that come with it. `module` is a plan module, `feature` a plan feature. */
export const HOTEL_OPTIONAL_PERMISSIONS: ReadonlyArray<{ module?: string; feature?: string; groups: readonly string[]; keys: readonly string[] }> = [
  { module: "restaurant", groups: ["restaurant"], keys: ["settings.restaurant"] },
  { module: "catering", groups: ["catering"], keys: [] },
  { feature: "appointments.booking", groups: ["appointments"], keys: [] },
  { feature: "sales.memberships", groups: ["memberships"], keys: [] },
  { feature: "sales.quotations", groups: ["quotations"], keys: ["settings.quotations"] },
  { feature: "sales.orders", groups: ["sales_orders"], keys: ["inventory.pick"] },
  { feature: "sales.gift_cards", groups: ["gift_cards"], keys: ["settings.gift_cards"] },
  { feature: "sales.loyalty", groups: ["loyalty"], keys: ["settings.loyalty"] },
  { feature: "pos.kiosk", groups: [], keys: ["pos.kiosk_orders"] },
];

/** The type-only feature that makes a business a hotel. */
export const HOTEL_TYPE_FEATURE = "hotel.pms";

const keysOf = (groups: readonly string[], keys: readonly string[]): string[] => [
  ...PERMISSION_GROUPS.filter((group) => groups.includes(group.key)).flatMap((group) => group.permissions),
  ...keys,
];

/** What is on for the business: its plan's modules and features (the shell's `modules` and `features`). */
export interface HotelScopeFacts {
  isOn: (kind: "module" | "feature", key: string) => boolean;
}

/** The keys hidden from a hotel's roles, given what is on for it. */
export function hotelHiddenPermissions(facts: HotelScopeFacts): ReadonlySet<string> {
  const hidden = new Set(keysOf(NEVER_GROUPS, NEVER_KEYS));
  for (const option of HOTEL_OPTIONAL_PERMISSIONS) {
    const on = option.module ? facts.isOn("module", option.module) : option.feature ? facts.isOn("feature", option.feature) : true;
    if (!on) for (const key of keysOf(option.groups, option.keys)) hidden.add(key);
  }
  return hidden;
}

const NOTHING: ReadonlySet<string> = new Set();

/**
 * The keys hidden from this business's roles screen, from the shell: none unless it is a hotel (`hotel.pms` among its
 * features). A shell without `features` (a client built before them) hides nothing.
 */
export function hiddenRolePermissions(shell: { features?: readonly string[] | null; modules?: readonly string[] | null }): ReadonlySet<string> {
  const features = new Set(shell.features ?? []);
  if (!features.has(HOTEL_TYPE_FEATURE)) return NOTHING;
  const modules = new Set(shell.modules ?? []);
  return hotelHiddenPermissions({ isOn: (kind, key) => (kind === "module" ? modules.has(key) : features.has(key)) });
}

/**
 * Gym & Club fixes (E21): the permission groups a gym's Staff → Roles leaves out: other trades' and modules' work it does not have
 * (catering, the hotel, the restaurant, the laundry, a clinic's records, installment selling), each shown again once its feature is
 * on for the shop. Only the screen: a role keeps every key it holds. Pure.
 */
export const GYM_TYPE_FEATURE = "gym.members";
const GYM_OTHER_TRADES: ReadonlyArray<{ feature: string; groups: readonly string[] }> = [
  { feature: "catering.events", groups: ["catering"] },
  { feature: HOTEL_TYPE_FEATURE, groups: ["hotel"] },
  { feature: "restaurant", groups: ["restaurant"] },
  { feature: "laundry.garments", groups: ["laundry"] },
  { feature: "clinic.records", groups: ["clinic"] },
  { feature: "installments", groups: ["installments"] },
];

export function gymHiddenPermissions(isOn: (feature: string) => boolean): ReadonlySet<string> {
  const hidden = new Set<string>();
  for (const trade of GYM_OTHER_TRADES) if (!isOn(trade.feature)) for (const key of keysOf(trade.groups, [])) hidden.add(key);
  return hidden;
}
