/**
 * QA round 2 (DC-3, DC-4, DC-9): the words on a plan tile are never cut by an ellipsis. A tile on a plan shrunk to fit is about 56px wide,
 * so what goes on it is chosen by whether it fits: the first of a ladder of spellings (from the most exact to the shortest) that fits the
 * room at the size it is drawn, else none (the row is left out and the tile's name and icon carry it, its aria-label says the rest).
 * The width is an estimate by character (a browser measures the real one), kept a little wide so a tile errs on dropping a row.
 */

/** Advance of one character in em, in a bold UI face with tabular figures: digits wide, separators narrow, capitals and symbols wider than letters. */
function advanceOf(char: string): number {
  if (/\d/.test(char)) return 0.64;
  if (/[.,:'\s]/.test(char)) return 0.34;
  if (/[il|!]/.test(char)) return 0.3;
  if (/[mwMW]/.test(char)) return 0.9;
  if (/[A-Z]/.test(char)) return 0.7;
  if (/[a-z]/.test(char)) return 0.58;
  return 0.8;
}

/** The estimated width of `text` in px at `size` px. */
export function textWidth(text: string, size: number): number {
  let em = 0;
  for (const char of text) em += advanceOf(char);
  return em * size * 1.04;
}

/** The first of `candidates` (most exact first) whose estimated width at `size` fits `room` px; null when none does. */
export function firstFitting(candidates: readonly string[], size: number, room: number): string | null {
  return candidates.find((text) => textWidth(text, size) <= room) ?? null;
}
