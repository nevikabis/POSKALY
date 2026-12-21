import { parsePhoneNumberFromString } from "libphonenumber-js/min";

/**
 * The keys the counter search finds a customer (or a supplier) by, in one
 * place for the model that stores them and the query that reads them.
 *
 * The search is a prefix search on an index, never a scan: a cashier types
 * the start of a name ("rah" for "Abdur Rahim") or of a phone number ("0171",
 * "171", "+880171") with a queue in front of them. Both are stored as
 * lowercase keys, one row each (`customer_search_keys`, `supplier_search_keys`,
 * written by lib/parties/party-store.ts), so `key LIKE 'rah%'` is an index
 * range.
 *
 * Pure and client-safe: the till's offline customer list can match the same
 * way.
 */

const MIN_WORD_LENGTH = 1;
/** Words of a name kept as keys; a name is rarely longer, and the array stays small. */
const MAX_NAME_WORDS = 6;

/**
 * A name folded for matching: lowercase, spaces collapsed, and accents taken
 * off Latin letters only ("José" → "jose"). Marks are left on every other
 * script: a Bengali vowel sign is part of the letter, not decoration.
 */
export function foldName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFD")
    .replace(/([A-Za-z])\p{M}+/gu, "$1")
    .normalize("NFC")
    .toLocaleLowerCase("en")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The whole name and every later word on its own ("abdur rahim", "rahim"), so
 * typing the start of a family name finds the person too.
 */
export function nameSearchKeys(name: unknown): string[] {
  const folded = foldName(name);
  if (!folded) return [];
  const words = folded.split(" ").filter((word) => word.length >= MIN_WORD_LENGTH);
  const keys = new Set<string>([folded]);
  for (let index = 1; index < Math.min(words.length, MAX_NAME_WORDS); index += 1) {
    keys.add(words.slice(index).join(" "));
  }
  return [...keys];
}

/**
 * A stored E.164 number in the three ways a cashier may start typing it: with
 * the country code ("8801711…"), the national number alone ("1711…"), and the
 * national form with its trunk prefix ("01711…"). Digits only.
 */
export function phoneSearchKeys(e164: unknown): string[] {
  if (typeof e164 !== "string" || !e164.trim()) return [];
  const keys = new Set<string>();
  const digits = e164.replace(/\D/g, "");
  if (digits) keys.add(digits);
  const parsed = parsePhoneNumberFromString(e164.trim());
  if (parsed) {
    keys.add(String(parsed.nationalNumber));
    const national = parsed.formatNational().replace(/\D/g, "");
    if (national) keys.add(national);
  }
  return [...keys];
}

/** Digits worth searching a phone prefix by: three or more. */
export function phoneSearchDigits(term: string): string | null {
  const digits = term.replace(/\D/g, "");
  return digits.length >= 3 ? digits : null;
}
