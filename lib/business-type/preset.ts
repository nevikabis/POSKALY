/**
 * BT port wave 0: the preset shape of posmic's packages/core/src/install/install-preset.ts and preset-seeds.ts,
 * kept as data. Wave 0 writes categories, units, option templates and settings (./apply-preset.ts); the
 * rest (restaurant floor, queue, starter services, taxes, report views, nav pins, role starters) is carried
 * for the wave that ports its module, which then writes it.
 */

export const VERTICAL_MODULES = ["retail", "restaurant", "services", "wholesale", "digital"] as const;
export type VerticalModule = (typeof VERTICAL_MODULES)[number];

/** A business type key as stored (`settings.business_type`): lower case, digits and underscores. */
export const BUSINESS_TYPE_KEY_PATTERN = "^[a-z][a-z0-9_]{1,39}$";

export interface PresetCategory {
  name: string;
  /** One of lib/catalog/category-icons.ts; an icon Posify lacks is dropped when written. */
  icon: string;
}

export interface PresetUnit {
  name: string;
  symbol: string;
  decimals: number;
}

export type PresetOptionValue = string | { value: string; colorCode: string };

export interface PresetOptionTemplate {
  name: string;
  type?: "text" | "color";
  values: readonly PresetOptionValue[];
}

export interface PresetReportView {
  name: string;
  report: string;
  query?: Readonly<Record<string, string>>;
}

export interface InstallPreset {
  categories: readonly PresetCategory[];
  units: readonly PresetUnit[];
  /** Dotted settings paths as `updateSettings` takes them; a path Posify lacks is skipped when written. */
  settings: Readonly<Record<string, unknown>>;
  optionTemplates?: readonly PresetOptionTemplate[];
  reportViews?: readonly PresetReportView[];
  navPins?: readonly string[];
  /** Restaurant wave (8). */
  restaurant?: unknown;
  /** Appointments wave (5). */
  queue?: unknown;
  starterServices?: readonly unknown[];
  taxes?: unknown;
  roleStarters?: readonly string[];
  /** Appointments wave (5): the trade's role keys. */
  roles?: readonly string[];
  /** Catering port (D-805): sample menu packages with their sections (lib/catering/packages/package-preset.ts). */
  catering?: unknown;
}

export const EMPTY_INSTALL_PRESET: InstallPreset = { categories: [], units: [], settings: {} };
