/**
 * BT T1 Fashion (D-760): how a style's sizes and colours are read from the variant options it already has (no field of
 * its own): the option named a size ("Size", "Shoe size", "Waist size", "সাইজ") is its size, the one named a colour
 * ("Colour", "Color", "রং") or whose values carry a swatch is its colour. One size is the same size across styles and
 * colours ("XXL" and "2XL", "Medium" and "M", "Free size" and "One size"), and sizes sort as a shop reads them: XS to
 * 5XL, then numbers (28, 30, 38.5, "2-3Y"), then free size, then the rest by name.
 *
 * Pure and runtime-free, so the till's grid (offline too) and the sales by size report read a variant the same way.
 */

/** The type-only plan feature (F1) every fashion workflow sits behind: only a fashion shop has it. */
export const FASHION_SIZING = "fashion.sizing";

const wordsOf = (name: string) => name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

const SIZE_WORDS = /(^| )(size|sizes)( |$)|সাইজ|মাপ/u;
const COLOUR_WORDS = /(^| )(colou?rs?|shades?)( |$)|রং|রঙ/u;

/** Whether an option's name says it is a size. */
export function isSizeOptionName(name: string): boolean {
  return SIZE_WORDS.test(wordsOf(name));
}

/** Whether an option's name says it is a colour. */
export function isColourOptionName(name: string): boolean {
  return COLOUR_WORDS.test(wordsOf(name));
}

type NamedOption = { _id: string; name: string; values?: ReadonlyArray<{ value?: string; colorCode?: string | null }> };

/** A product's size option: the first named a size. */
export function sizeOptionOf<T extends NamedOption>(options: readonly T[] | null | undefined): T | undefined {
  return (options ?? []).find((option) => isSizeOptionName(option.name));
}

/** A product's colour option: the first (not its size) named a colour, else the first whose values carry a swatch. */
export function colourOptionOf<T extends NamedOption>(options: readonly T[] | null | undefined): T | undefined {
  const rest = (options ?? []).filter((option) => !isSizeOptionName(option.name));
  return rest.find((option) => isColourOptionName(option.name)) ?? rest.find((option) => option.values?.some((value) => value.colorCode));
}

/** The letter sizes' long names, read as their letters. */
const LETTER_WORDS: Record<string, string> = {
  SMALL: "S",
  MEDIUM: "M",
  MED: "M",
  LARGE: "L",
  EXTRASMALL: "XS",
  XSMALL: "XS",
  EXTRALARGE: "XL",
  XLARGE: "XL",
  XXLARGE: "2XL",
  XXXLARGE: "3XL",
};
const FREE_WORDS = new Set(["FREE", "FREESIZE", "ONESIZE", "OS", "OSFA", "ONESIZEFITSALL"]);
/** XS … XXXXXS, XL … XXXXXL, and 2XS … 9XL. */
const LETTER = /^(?:(X{1,6})|(\d)X)(S|L)$/;

/**
 * One size's key, the same for every way a shop writes it: upper case, without spaces; letter sizes by their letters
 * ("xxl", "XX-L", "2XL", "XX Large" are all "2XL"; "Medium" is "M"); every free size is "FREE". Anything else keeps its
 * own spelling ("2-3Y", "EU 38").
 */
export function sizeKey(value: string): string {
  const key = value.normalize("NFKC").toUpperCase().replace(/\s+/g, "");
  const letters = key.replace(/[-_.]/g, "");
  if (FREE_WORDS.has(letters)) return "FREE";
  const word = LETTER_WORDS[letters];
  if (word) return word;
  if (letters === "S" || letters === "M" || letters === "L") return letters;
  const match = LETTER.exec(letters);
  if (match) {
    const count = match[1] ? match[1].length : Number(match[2]);
    if (count >= 1) return count === 1 ? `X${match[3]}` : `${count}X${match[3]}`;
  }
  return key;
}

/** A letter size's place: 9XS … 2XS, XS, S, M, L, XL, 2XL … 9XL. Null for any other. */
function letterRank(key: string): number | null {
  if (key === "S") return 30;
  if (key === "M") return 40;
  if (key === "L") return 50;
  const match = /^(\d?)X(S|L)$/.exec(key);
  if (!match) return null;
  const count = match[1] ? Number(match[1]) : 1;
  return match[2] === "S" ? 30 - count : 50 + count;
}

const leadingNumber = (value: string) => {
  const match = /^\s*(?:[A-Za-z]{1,3}\s*)?(\d+(?:[.,]\d+)?)/.exec(value);
  return match ? Number(match[1]!.replace(",", ".")) : null;
};

/** Where a size sorts: letters, then numbers (a leading country code such as "EU" is passed over), free size, the rest. */
function sizePlace(value: string): [number, number, string] {
  const key = sizeKey(value);
  const letter = letterRank(key);
  if (letter !== null) return [0, letter, key];
  const number = leadingNumber(value);
  if (number !== null) return [1, number, key];
  if (key === "FREE") return [2, 0, key];
  return [3, 0, key];
}

/** Sizes in a shop's order (see the file's note); equal keys compare 0. */
export function compareSizes(a: string, b: string): number {
  const [groupA, rankA, keyA] = sizePlace(a);
  const [groupB, rankB, keyB] = sizePlace(b);
  return groupA - groupB || rankA - rankB || (keyA < keyB ? -1 : keyA > keyB ? 1 : 0);
}

type ValueOfVariant = { optionId: string; optionName?: string; value: string };

/**
 * A variant's size: its value of the product's size option, else (an option the product no longer lists) its value of an
 * option it names a size. Null when it has none.
 */
export function sizeOfVariant(options: readonly NamedOption[] | null | undefined, optionValues: readonly ValueOfVariant[] | null | undefined): string | null {
  const values = optionValues ?? [];
  const option = sizeOptionOf(options);
  const own = option ? values.find((entry) => entry.optionId === option._id) : undefined;
  const named = own ?? values.find((entry) => entry.optionName && isSizeOptionName(entry.optionName));
  const value = named?.value.trim();
  return value ? value : null;
}

// ── The till's grid ─────────────────────────────────────────────────────────

export type MatrixOption = { _id: string; name: string; values: ReadonlyArray<{ _id: string; value: string }> };
export type MatrixVariant = { _id: string; optionValues?: ReadonlyArray<{ optionId: string; value: string }> };

export interface SizeMatrixRow<V> {
  /** The variant's other options' values, in the product's order ("Red", "Red / Cotton"); "" when it has only a size. */
  label: string;
  /** One per size, in `sizes`' order: the variant of this row in that size, or null when the style has none. */
  cells: Array<V | null>;
}

export interface SizeMatrix<V> {
  /** The size option's name ("Size", "Shoe size"). */
  sizeName: string;
  /** The other options' names, joined as a row's label is ("Colour"); "" when there are none. */
  rowName: string;
  /** The sizes the variants come in, in the size option's own order (any other after, in size order). */
  sizes: string[];
  rows: Array<SizeMatrixRow<V>>;
}

/**
 * A style's variants as a grid, a row per colour (or per combination of its other options) and a column per size. Null
 * when it cannot be one: no size option, a variant without a size, or two variants in one cell; the till then lists them.
 */
export function sizeMatrixOf<V extends MatrixVariant>(options: readonly MatrixOption[] | null | undefined, variants: readonly V[]): SizeMatrix<V> | null {
  const size = sizeOptionOf(options);
  if (!size || variants.length === 0) return null;
  const others = (options ?? []).filter((option) => option._id !== size._id);
  const valueOf = (variant: V, optionId: string) => variant.optionValues?.find((entry) => entry.optionId === optionId)?.value.trim() ?? "";

  const ownOrder = size.values.map((entry) => entry.value.trim());
  const used = new Set<string>();
  for (const variant of variants) {
    const value = valueOf(variant, size._id);
    if (!value) return null;
    used.add(value);
  }
  const listed = ownOrder.filter((value, index) => used.has(value) && ownOrder.indexOf(value) === index);
  const unlisted = [...used].filter((value) => !ownOrder.includes(value)).sort(compareSizes);
  const sizes = [...listed, ...unlisted];

  // A row's place: each other option's value at its place in that option's list (one it does not list goes after).
  const placeOf = (variant: V) =>
    others.map((option) => {
      const index = option.values.findIndex((entry) => entry.value.trim() === valueOf(variant, option._id));
      return index < 0 ? option.values.length : index;
    });
  const rows = new Map<string, { label: string; place: number[]; cells: Array<V | null> }>();
  for (const variant of variants) {
    const label = others.map((option) => valueOf(variant, option._id)).filter(Boolean).join(" / ");
    let row = rows.get(label);
    if (!row) {
      row = { label, place: placeOf(variant), cells: sizes.map(() => null) };
      rows.set(label, row);
    }
    const column = sizes.indexOf(valueOf(variant, size._id));
    if (row.cells[column]) return null;
    row.cells[column] = variant;
  }
  const ordered = [...rows.values()].sort((a, b) => {
    for (let index = 0; index < a.place.length; index += 1) {
      const difference = a.place[index]! - b.place[index]!;
      if (difference) return difference;
    }
    return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
  });
  return {
    sizeName: size.name,
    rowName: others.map((option) => option.name).join(" / "),
    sizes,
    rows: ordered.map(({ label, cells }) => ({ label, cells })),
  };
}

// ── Broken size sets (BT T2, D-766) ─────────────────────────────────────────

export interface BrokenRow {
  /** The row's label (its colour); "" for a style with only a size. */
  label: string;
  /** The sizes the row comes in that the branch has none of, in the grid's order. */
  missing: string[];
  /** The sizes it has, with how many. */
  inStock: Array<{ size: string; quantity: number }>;
}

/**
 * The rows of a style's grid a branch holds only part of: at least one of its sizes in stock and at least one at none
 * (`available` ≤ 0). A row with every size out is sold out, not broken (the low stock report has it); one with all in
 * stock is whole. The expected set is the sizes the row comes in (a dash in the grid is not missing).
 */
export function brokenRowsOf<V extends MatrixVariant>(matrix: SizeMatrix<V>, available: (variant: V) => number): BrokenRow[] {
  const broken: BrokenRow[] = [];
  for (const row of matrix.rows) {
    const missing: string[] = [];
    const inStock: BrokenRow["inStock"] = [];
    row.cells.forEach((variant, index) => {
      if (!variant) return;
      const quantity = available(variant);
      if (quantity > 0) inStock.push({ size: matrix.sizes[index]!, quantity });
      else missing.push(matrix.sizes[index]!);
    });
    if (missing.length > 0 && inStock.length > 0) broken.push({ label: row.label, missing, inStock });
  }
  return broken;
}
