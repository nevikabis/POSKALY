/**
 * The editor-side shape of a category's variant option template, and the
 * conversions to and from what the category API stores. A trimmed copy of the
 * product variants manager's helpers: a category keeps option names and values
 * only — no variants, prices or stock.
 */

export interface OptionValue {
  id: string;
  value: string;
  colorCode?: string;
  position: number;
}

export interface ProductOption {
  id: string;
  name: string;
  values: OptionValue[];
  position: number;
}

/** What GET /api/categories/{id} returns in `options`, and what PUT takes back. */
export interface StoredCategoryOption {
  _id: string;
  name: string;
  position: number;
  values: { _id: string; value: string; colorCode?: string; position: number }[];
}

export const MAX_OPTION_COUNT = 5;

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * A fresh id for an option or value. `crypto.randomUUID` exists only in a
 * secure context, and a till on the shop's network is often opened over plain
 * http by IP address, so there is a fallback.
 */
export function generateId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;
}

/** How many variants a product filed here would start with. */
export function countCombinations(options: ProductOption[]): number {
  const valid = options.filter((option) => option.name.trim() && option.values.length > 0);
  if (valid.length === 0) return 0;
  return valid.reduce((total, option) => total * option.values.length, 1);
}

/** Stored options (server `_id` shape) into the editor's `id` shape, keeping the ids. */
export function fromStoredOptions(options: readonly StoredCategoryOption[] | undefined): ProductOption[] {
  return (options ?? []).map((option, optionIndex) => ({
    id: String(option._id || generateId()),
    name: String(option.name || ""),
    position: typeof option.position === "number" ? option.position : optionIndex,
    values: (option.values ?? []).map((value, valueIndex) => ({
      id: String(value._id || generateId()),
      value: String(value.value || ""),
      colorCode: typeof value.colorCode === "string" ? value.colorCode : undefined,
      position: typeof value.position === "number" ? value.position : valueIndex,
    })),
  }));
}

/**
 * The editor's options back into the stored shape, in order, without the
 * incomplete ones (no name, or no values) and without blank values.
 */
export function toStoredOptions(options: readonly ProductOption[]): StoredCategoryOption[] {
  return [...options]
    .sort((a, b) => a.position - b.position)
    .filter((option) => option.name.trim() && option.values.some((value) => value.value.trim()))
    .map((option, optionIndex) => ({
      _id: option.id,
      name: option.name.trim(),
      position: optionIndex,
      values: [...option.values]
        .sort((a, b) => a.position - b.position)
        .filter((value) => value.value.trim())
        .map((value, valueIndex) => ({
          _id: value.id,
          value: value.value.trim(),
          ...(value.colorCode && HEX_COLOR.test(value.colorCode) ? { colorCode: value.colorCode } : {}),
          position: valueIndex,
        })),
    }));
}
