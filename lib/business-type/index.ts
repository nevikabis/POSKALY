import "server-only";

import { eq, sql } from "drizzle-orm";
import { expandPermissionKeys } from "@/config/permissions.config";
import { roleStarter } from "@/lib/access/role-starters";
import { isCategoryIcon } from "@/lib/catalog/category-icons";
import { applyQueuePreset, type QueuePreset } from "@/lib/queue/queue-preset";
import { slugify } from "@/lib/catalog/slug";
import { newId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { categories, globalVariants, roles, settings as settingsTable, units } from "@/lib/pg/schema";
import { runTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { applyRestaurantPreset, type RestaurantPreset } from "@/lib/restaurant/restaurant-preset";
import { applyCateringPreset, type CateringPreset } from "@/lib/catering/packages/package-preset";
import { settingsSpecAt } from "@/lib/settings/settings-schema";
import { ensureSettingsRow, getSettingsLean, updateSettings } from "@/lib/settings/settings-store";
import { SETTINGS_SINGLETON_KEY } from "@/lib/settings/settings-types";
import {
  CATERING_ADDON_SETTING,
  CATERING_ADDON_TYPES,
  CATERING_FEATURES,
  CLOSED_FOOD_FEATURES,
  CLOSED_HOTEL_FEATURES,
  FOOD_SERVICE_TYPES,
  DEFAULT_BUSINESS_TYPE,
  findBusinessType,
  typeFeatures,
  type BusinessType,
} from "./catalogue";
import type { InstallPreset } from "./preset";
import { sharedFeatureSwitch, typeDefaultKeysFor, typeDefaultsFor, withListAdds } from "./type-defaults";

/**
 * BT port wave 0: one business type per shop (docs/CLOUD_PORT.md).
 *
 * - `getBusinessType()`: the shop's type key (general_retail before /install chose one).
 * - `hasFeature(key)`: a shared feature's Settings switch, or a type-only feature of the shop's type.
 * - `setBusinessType(key)`: the only writer. /install calls it once, inside its transaction; the type is locked
 *   after that, and only `{ force: true }` (a future admin change) may write it again.
 */

export * from "./catalogue";
export { SHARED_FEATURE_SWITCHES, sharedFeatureSwitch } from "./type-defaults";

export class BusinessTypeLockedError extends Error {
  constructor() {
    super("The business type is locked");
    this.name = "BusinessTypeLockedError";
  }
}

/** The shop's business type key; the default before /install chose one. */
export async function getBusinessType(): Promise<string> {
  const data = await getSettingsLean();
  return data.businessType ?? DEFAULT_BUSINESS_TYPE;
}

function valueAt(target: unknown, path: string): unknown {
  let node = target;
  for (const key of path.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/**
 * Whether a feature is open for this shop. A shared feature (a key of `SHARED_FEATURE_SWITCHES`) is open while its
 * Settings switch is on, whatever the type. Any other key is type-only: open only when the shop's type names it
 * (its verticals or `features`). Menus hide what this denies; APIs answer 403.
 */
export async function hasFeature(key: string): Promise<boolean> {
  const data = await getSettingsLean();
  const type = findBusinessType(data.businessType ?? DEFAULT_BUSINESS_TYPE);
  if (type?.key === "hotel" && CLOSED_HOTEL_FEATURES.has(key)) return false;
  // Posmic D-817 (R6): job cards and queue tickets are not for a restaurant, a cafe or quick service.
  if (type && FOOD_SERVICE_TYPES.includes(type.key) && CLOSED_FOOD_FEATURES.has(key)) return false;
  // Posmic D-853, D-854: a restaurant's catering is its owner's add-on switch.
  if (type && CATERING_FEATURES.includes(key) && CATERING_ADDON_TYPES.includes(type.key)) return valueAt(data, CATERING_ADDON_SETTING) === true;
  const features = typeFeatures(type);
  if (key === "appointments.booking") return features.includes("services") && valueAt(data, "appointments.enabled") !== false;
  if (key === "queue.tickets") return features.includes("services");
  // A type that carries a shared feature as its own (the retired Electronics with installments) has it whatever the switch says.
  if (features.includes(key)) return true;
  const shared = sharedFeatureSwitch(key);
  if (shared) {
    const current = valueAt(data, shared.setting);
    return shared.adds ? Array.isArray(current) && current.includes(shared.on) : current === shared.on;
  }
  return features.includes(key);
}

/** `hasFeature`, for a route: throws the 403 the API answers with when the feature is closed. */
export async function assertFeature(key: string): Promise<void> {
  if (!(await hasFeature(key))) {
    const { AuthorizationError } = await import("@/lib/api/errors");
    throw new AuthorizationError(featureUnavailableMessage(key));
  }
}

export function featureUnavailableMessage(key: string): string {
  return sharedFeatureSwitch(key)
    ? "This feature is switched off in Settings."
    : "This feature is not available for this type of business.";
}

/**
 * The preset's rows (categories, units, option templates) into the shop, in the caller's transaction. A name
 * already there is kept. The preset's other parts wait for the wave that ports their module.
 */
export async function applyBusinessTypePreset(
  preset: InstallPreset,
  executor: Executor,
  options: { categories?: boolean; categorySlugs?: readonly string[] } = {},
): Promise<{ created: number }> {
  let created = 0;
  if (preset.units.length > 0) {
    const inserted = await executor
      .insert(units)
      .values(preset.units.map((unit) => ({ name: unit.name, symbol: unit.symbol, decimals: unit.decimals, isActive: true })))
      .onConflictDoNothing()
      .returning({ _id: units._id });
    created += inserted.length;
  }
  if (options.categories !== false && preset.categories.length > 0) {
    const inserted = await executor
      .insert(categories)
      .values(
        preset.categories.map((category, order) => ({
          name: category.name,
          slug: options.categorySlugs?.[order] ?? slugify(category.name),
          icon: isCategoryIcon(category.icon) ? category.icon : null,
          order,
          isActive: true,
        })),
      )
      .onConflictDoNothing()
      .returning({ _id: categories._id });
    created += inserted.length;
  }
  if (preset.optionTemplates?.length) {
    const existing = new Set((await executor.select({ name: globalVariants.name }).from(globalVariants)).map((row) => row.name));
    const rows = preset.optionTemplates
      .filter((template) => !existing.has(template.name))
      .map((template, position) => ({
        name: template.name,
        type: template.type ?? "text",
        position,
        isActive: true,
        values: template.values.map((value, index) =>
          typeof value === "string"
            ? { _id: newId(), value, position: index }
            : { _id: newId(), value: value.value, colorCode: value.colorCode, position: index },
        ),
      }));
    if (rows.length > 0) {
      await executor.insert(globalVariants).values(rows);
      created += rows.length;
    }
  }
  return { created };
}

/** The preset's settings and the type's shared-feature defaults, as one save's paths (paths Posify lacks dropped). */
export function businessTypeSettings(type: BusinessType, currency?: string | null): Record<string, unknown> {
  // Gym & Club fixes (A2): bKash and Nagad only for a shop that sells in taka.
  const defaults = typeDefaultsFor(typeDefaultKeysFor(type, currency), { featureOn: () => true, stored: null });
  const merged = withListAdds({ ...type.preset.settings, ...defaults.settings }, defaults.adds);
  return Object.fromEntries(Object.entries(merged).filter(([path]) => settingsSpecAt(path) !== null));
}

/**
 * The shop's business type: the one writer. Sets the key and its lock, writes the type's preset rows and its
 * settings with its shared-feature defaults, all in one transaction (the caller's when given). Refuses a type
 * the catalogue lacks, one not ready (unless forced), and a shop whose type is already locked (unless forced).
 */
export async function setBusinessType(
  key: string,
  options: { tx?: Tx; force?: boolean; categories?: boolean; locale?: string; currency?: string | null } = {},
): Promise<{ type: BusinessType; created: number }> {
  const type = findBusinessType(key);
  if (!type) throw new Error(`Unknown business type: ${key}`);
  if (!type.ready && !options.force) throw new Error(`The business type "${key}" is not ready`);
  // Posmic D-853: a retired type (catering) is offered to no new shop.
  if (type.retired && !options.force) throw new Error(`The business type "${key}" is no longer offered`);

  const work = async (tx: Tx) => {
    await ensureSettingsRow(tx);
    const [row] = await tx
      .select({ businessTypeLockedAt: settingsTable.businessTypeLockedAt, installedAt: settingsTable.installedAt })
      .from(settingsTable)
      .where(eq(settingsTable.key, SETTINGS_SINGLETON_KEY))
      .for("update");
    // Locked once the shop is installed; a wizard run that failed before its stamp may choose again.
    if (row?.businessTypeLockedAt && row.installedAt && !options.force) throw new BusinessTypeLockedError();
    await tx
      .update(settingsTable)
      .set({ businessType: type.key, businessTypeLockedAt: new Date() })
      .where(eq(settingsTable.key, SETTINGS_SINGLETON_KEY));
    const banglaCategories: Record<string, string> = {
      Phones: "ফোন", Computers: "কম্পিউটার", Audio: "অডিও", TV: "টিভি",
      Cameras: "ক্যামেরা", Accessories: "আনুষঙ্গিক পণ্য", Batteries: "ব্যাটারি",
      Appliances: "গৃহস্থালি যন্ত্রপাতি", "TV and audio": "টিভি ও অডিও", Furniture: "আসবাবপত্র",
    };
    const preset = options.locale === "bn" && ["electronics", "electronics_installments"].includes(type.key)
      ? { ...type.preset, categories: type.preset.categories.map((category) => ({ ...category, name: banglaCategories[category.name] ?? category.name })) }
      : type.preset;
    const { created } = await applyBusinessTypePreset(preset, tx, { categories: options.categories, categorySlugs: type.preset.categories.map((category) => slugify(category.name)) });
    const updates = businessTypeSettings(type, options.currency);
    if (Object.keys(updates).length > 0) await updateSettings(updates, { validate: false, tx });
    return { type, created };
  };
  return options.tx ? work(options.tx) : runTransaction("business-type:set", work);
}

/**
 * BT port wave 5 (posmic preset-seeds, D-752): each of the preset's `roles` made once as an ordinary custom role from
 * its role starter, by the starter's English name. A role the shop already has by that name or slug stays as it is.
 */
async function applyPresetRoles(keys: readonly string[], tx: Tx): Promise<number> {
  let created = 0;
  for (const key of keys) {
    const starter = roleStarter(key);
    if (!starter) continue;
    const [clash] = await tx.select({ _id: roles._id }).from(roles).where(sql`lower(${roles.name}) = lower(${starter.name})`).limit(1);
    if (clash) continue;
    const made = await tx
      .insert(roles)
      .values({
        name: starter.name,
        slug: slugify(starter.name),
        description: starter.description,
        permissions: expandPermissionKeys(starter.permissions),
        isSystem: false,
      })
      .onConflictDoNothing()
      .returning({ _id: roles._id });
    created += made.length;
  }
  return created;
}

/**
 * The type's branch starter at the default branch: a restaurant's floor, tables, stations and modifier groups (wave
 * 8); a salon's or clinic's walk-in queue and its starter roles (wave 5). /install calls it after `installDefaults`
 * made the branch and after the sample data, so a station takes the categories of its names. Writes nothing for a
 * type without one, or a branch already set up.
 */
export async function applyBusinessTypeBranchStarter(): Promise<{ created: number }> {
  const preset = findBusinessType((await readBusinessType()) ?? "")?.preset;
  if (!preset || (!preset.restaurant && !preset.queue && !preset.roles?.length && !preset.catering)) return { created: 0 };
  return runTransaction("business-type:branch-starter", async (tx) => {
    let created = 0;
    if (preset.restaurant) created += (await applyRestaurantPreset(preset.restaurant as RestaurantPreset, tx)).created;
    if (preset.queue) created += (await applyQueuePreset(preset.queue as QueuePreset, tx)).created;
    if (preset.roles?.length) created += await applyPresetRoles(preset.roles, tx);
    // Catering port (D-805): the sample packages, after the categories so a package's bill item finds "Packages".
    if (preset.catering) created += (await applyCateringPreset(preset.catering as CateringPreset, tx)).created;
    return { created };
  });
}

/** For a caller outside a request (scripts): the stored type, read directly. */
export async function readBusinessType(executor: Executor = getDb()): Promise<string | null> {
  const [row] = await executor
    .select({ businessType: settingsTable.businessType })
    .from(settingsTable)
    .where(eq(settingsTable.key, SETTINGS_SINGLETON_KEY))
    .limit(1);
  return row?.businessType ?? null;
}
