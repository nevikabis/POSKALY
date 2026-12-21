/**
 * The letter scroller's marks (COUNTER-2 §4.10), ported from the phone's `LetterIndex.kt` so a catalogue reads the same on both: the
 * mark a name files under, the strip drawn for a list of names, and the row each mark jumps to. Pure.
 */

/** The quick keys' mark, first on the strip when the till has favourites. */
export const FAVOURITES_KEY = "★";
/** The mark of names that start with a digit or a sign. */
export const OTHERS_KEY = "#";
/** The strip is drawn from this many products: a shorter list scrolls by hand in a moment. */
export const LETTER_INDEX_MIN = 24;

/** One mark: the `key` it draws, whether a product files under it, and the product it jumps to (null for the star, which opens Favourites). */
export interface LetterMark {
  key: string;
  present: boolean;
  firstIndex: number | null;
}

const isLatin = (key: string) => key.length === 1 && key >= "A" && key <= "Z";

/**
 * The mark a product `name` files under: its first letter as a capital A to Z, an accent dropped (É is E); `#` for a digit, a sign or
 * nothing; another script's letter as written (Bengali names keep their own).
 */
export function letterKeyOf(name: string): string {
  const first = Array.from(name.trimStart())[0];
  if (first === undefined) return OTHERS_KEY;
  const plain = first.normalize("NFD")[0]?.toUpperCase() ?? first;
  if (plain >= "A" && plain <= "Z") return plain;
  if (first.toLocaleLowerCase() !== first.toLocaleUpperCase() || /\p{L}/u.test(first)) return first.toLocaleUpperCase();
  return OTHERS_KEY;
}

/**
 * The scroller for products named `names`, in the order they are drawn. With a Latin name among them every mark from `#` to Z is drawn
 * (the strip keeps its shape), then another script's letters in the order their first products come. A mark with no product jumps to
 * the next mark that has one (past the last, to the last that has). The star leads when the till has favourites. Empty for no names.
 */
export function letterStrip(names: readonly string[], favourites: boolean): LetterMark[] {
  if (names.length === 0) return [];
  const first = new Map<string, number>();
  names.forEach((name, index) => {
    const key = letterKeyOf(name);
    if (!first.has(key)) first.set(key, index);
  });
  const latin = [...first.keys()].some(isLatin);
  const keys: string[] = [];
  if (latin || first.has(OTHERS_KEY)) keys.push(OTHERS_KEY);
  if (latin) for (let code = 65; code <= 90; code += 1) keys.push(String.fromCharCode(code));
  for (const key of first.keys()) if (key !== OTHERS_KEY && !isLatin(key)) keys.push(key);
  const targets = keys.map((key) => first.get(key) ?? null);
  const strip = keys.map<LetterMark>((key, index) => {
    const own = targets[index] ?? null;
    const after = targets.slice(index + 1).find((target) => target !== null) ?? null;
    const before = [...targets.slice(0, index)].reverse().find((target) => target !== null) ?? null;
    return { key, present: own !== null, firstIndex: own ?? after ?? before ?? 0 };
  });
  return favourites ? [{ key: FAVOURITES_KEY, present: true, firstIndex: null }, ...strip] : strip;
}

/**
 * The marks that fit a column with room for `capacity` of them: all of them when they fit, else evenly spread ones that keep the
 * first and the last (the star leads, `Z` ends). `capacity` of 0 or less means the column is not measured: all of them.
 */
export function thinMarks(marks: readonly LetterMark[], capacity: number): LetterMark[] {
  if (capacity <= 0 || marks.length <= capacity) return [...marks];
  const room = Math.max(2, capacity);
  const picked = new Set<number>();
  for (let slot = 0; slot < room; slot += 1) picked.add(Math.round((slot * (marks.length - 1)) / (room - 1)));
  return marks.filter((_, index) => picked.has(index));
}
