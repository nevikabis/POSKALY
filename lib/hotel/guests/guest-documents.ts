import type { HotelIdKind } from "@/lib/pg/schema";

/**
 * HC lane C (D-812, HC-07, Q8): one guest per identity document (pure rules).
 *
 * A document is known by its kind, its issuing country and its number written plainly (upper case, no spaces or dashes):
 * `nid:BD:1234567890`. The country is never guessed from the guest's nationality: an NID, a birth certificate or a driving
 * licence is the shop's own country's unless another is written; a passport must say its country; another document keeps
 * what is written (or none). Guests registered before kept their country as typed, so a domestic document also matches the
 * same number written with no country (`nid::1234567890`).
 */

export const DOMESTIC_ID_KINDS: readonly HotelIdKind[] = ["nid", "birth_certificate", "driving_licence"];

/** The number written plainly: upper case, without spaces, dashes, dots or slashes. */
export function plainDocumentNumber(value: unknown): string {
  return typeof value === "string" ? value.toUpperCase().replace(/[\s\-./]/g, "") : "";
}

/** The issuing country a document takes (see the module comment), or the problem when a passport says none. */
export function issuingCountryOf(kind: HotelIdKind, written: string | null | undefined, shopCountry: string | null): { country: string | null; problem: string | null } {
  const country = written && /^[A-Za-z]{2}$/.test(written) ? written.toUpperCase() : null;
  if (country) return { country, problem: null };
  if (kind === "passport") return { country: null, problem: "Say which country issued the passport" };
  // The shop's country unknown (no SMS country nor shop phone): the document keeps none, and is still one per number.
  if (DOMESTIC_ID_KINDS.includes(kind)) return { country: shopCountry, problem: null };
  return { country: null, problem: null };
}

/** The document's key (null without a kind or a number). */
export function documentKeyOf(kind: HotelIdKind | null | undefined, country: string | null | undefined, number: unknown): string | null {
  const plain = plainDocumentNumber(number);
  if (!kind || !plain) return null;
  return `${kind}:${country ?? ""}:${plain}`.slice(0, 80);
}

/** The keys a document matches: its own and, for a domestic one, the same number with no country (registered before). */
export function documentKeysOf(kind: HotelIdKind | null | undefined, country: string | null | undefined, number: unknown): string[] {
  const own = documentKeyOf(kind, country, number);
  if (!own) return [];
  const bare = documentKeyOf(kind, null, number);
  return kind && DOMESTIC_ID_KINDS.includes(kind) && bare && bare !== own ? [own, bare] : [own];
}

/** The key two guests are compared by in the duplicates list: a domestic document with no country counts as the shop's. */
export function duplicateKeyOf(kind: HotelIdKind | null | undefined, country: string | null | undefined, number: unknown, shopCountry: string | null): string | null {
  const effective = country || (kind && DOMESTIC_ID_KINDS.includes(kind) ? shopCountry : null);
  return documentKeyOf(kind, effective, number);
}

/** Groups guests sharing a document key (pure): only the keys with two or more, oldest first in each. */
export function duplicateGroups<T extends { id: string; key: string | null; createdAt: Date }>(guests: readonly T[]): Array<{ key: string; guests: T[] }> {
  const byKey = new Map<string, T[]>();
  for (const guest of guests) {
    if (!guest.key) continue;
    const list = byKey.get(guest.key) ?? [];
    list.push(guest);
    byKey.set(guest.key, list);
  }
  return [...byKey.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => ({ key, guests: [...list].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}
