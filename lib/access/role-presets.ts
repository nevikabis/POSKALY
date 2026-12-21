import { SYSTEM_ROLE_PRESETS, type SystemRolePreset } from "@/config/permissions.config";

/**
 * Roles review 2 and 8: what the screens say about a preset role, and how far
 * a preset has moved from the permissions it shipped with. Client-safe and
 * pure, so the staff screens, the role editor and the server read one rule.
 *
 * A preset is stored with its English name. Until the owner renames it, every
 * screen shows the name (and a one-line description) in the reader's own
 * language; once renamed, the owner's own name is shown as stored.
 */

/** Any translator with an English fallback: `useFallbackTranslator`'s, or a server adapter. */
export type RoleTranslate = (key: string, fallback: string) => string;

export interface RoleNameFacts {
  name: string;
  slug?: string | null;
  /** When known: a custom role is never read as a preset, whatever its slug. */
  isSystem?: boolean | null;
}

/** English one-liners for the presets; the locale files carry them under `roles.presets.<key>.description`. */
export const PRESET_ROLE_DESCRIPTIONS: Record<string, string> = {
  administrator: "Everything in the business: sales, stock, money, staff, roles and settings.",
  manager: "Runs the shop day to day: the till, stock, buying, customers, reports and staff.",
  cashier: "Sells at the till, takes payments and returns, and looks up customers.",
  accountant: "Keeps the books: bills, payments, expenses, money and tax reports.",
  "stock-keeper": "Looks after stock: receives goods, moves and counts stock.",
  purchaser: "Buys stock: suppliers, purchase orders, receiving and returns.",
  supervisor: "Leads a shift: runs the till and approves voids, returns, price changes and drawer counts. No settings or staff.",
  "read-only": "Sees sales, stock, customers, money and reports, and changes nothing.",
  // Restaurant (D4).
  waiter: "Takes orders at the tables and sends them to the kitchen. No discounts, returns, voids or cash drawer.",
  kitchen: "Works the kitchen display and nothing else.",
  // Restaurant deliveries (rst-t4).
  rider: "Delivers the orders given to them and hands in what they collected at a till.",
  "external-accountant": "An outside accountant: keeps the books and reads the finance and tax reports. No till, staff or other settings.",
  // HRM2 (docs/HRM2_PLAN.md §4.19).
  "hr-manager": "Runs HR: files, roster, time, leave, letters, appraisals, training and hiring; approves pay runs, pay changes and claims.",
  "hr-officer": "Keeps employee files, the roster, time and leave, issues letters, records training and runs hiring. Sees no pay.",
  "payroll-officer": "Makes pay runs and bonus runs, keeps tax, provident fund and variable pay, and proposes pay changes. Cannot approve them.",
  "team-lead": "Opens HR and approves their own team's leave and claims as the team's manager. Given beside a till role.",
};

/** The preset a role was made from, or null for a custom role. */
export function presetOfRole(role: Pick<RoleNameFacts, "slug" | "isSystem">): SystemRolePreset | null {
  if (role.isSystem === false || !role.slug) return null;
  return SYSTEM_ROLE_PRESETS.find((preset) => preset.slug === role.slug) ?? null;
}

/** "stock-keeper" → "stockKeeper": the preset's key in the locale files. */
export function presetMessageKey(slug: string): string {
  return slug.replace(/-([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
}

/** A preset still carrying the English name it was created with. */
export function hasPresetName(role: RoleNameFacts): boolean {
  const preset = presetOfRole(role);
  return Boolean(preset && role.name.trim() === preset.name);
}

/**
 * The name to show for a role: a preset never renamed in the reader's
 * language, anything else as stored.
 */
export function roleDisplayName(role: RoleNameFacts, t: RoleTranslate): string {
  const preset = presetOfRole(role);
  if (preset && role.name.trim() === preset.name) {
    return t(`roles.presets.${presetMessageKey(preset.slug)}.name`, preset.name);
  }
  return role.name;
}

/** The role's own description, or a preset's translated one-liner when it has none. */
export function roleDisplayDescription(role: RoleNameFacts & { description?: string | null }, t: RoleTranslate): string {
  const own = role.description?.trim();
  if (own) return own;
  const preset = presetOfRole(role);
  if (!preset) return "";
  return t(`roles.presets.${presetMessageKey(preset.slug)}.description`, PRESET_ROLE_DESCRIPTIONS[preset.slug] ?? "");
}

export interface PermissionDiff {
  added: string[];
  removed: string[];
}

/** What going from `before` to `after` adds and takes away, each in `after`/`before` order. */
export function permissionDiff(before: readonly string[], after: readonly string[]): PermissionDiff {
  const was = new Set(before);
  const will = new Set(after);
  return {
    added: after.filter((key) => !was.has(key)),
    removed: before.filter((key) => !will.has(key)),
  };
}

/**
 * Roles review 8: what "Reset to default" would add and take away on a
 * preset (null for a custom role). Only keys the catalogue still knows count:
 * a retired key on the role grants nothing, so resetting leaves it out anyway.
 */
export function presetResetDiff(
  role: Pick<RoleNameFacts, "slug" | "isSystem"> & { permissions: readonly string[] },
  isKnown: (key: string) => boolean = () => true,
): PermissionDiff | null {
  const preset = presetOfRole(role);
  if (!preset) return null;
  return permissionDiff(role.permissions.filter(isKnown), preset.permissions.filter(isKnown));
}
