import { parsePhoneNumberFromString } from "libphonenumber-js/min";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { hasUnsafeAddressText } from "@/lib/customers/address-text";
import { countryCodeFor } from "@/lib/parties/countries";
import type { PartyAddress as IPartyAddress } from "@/lib/pg/schema/parties";

/**
 * A customer's or a supplier's contact details as the database keeps them:
 * a phone in E.164, an email lowercased, an address with its country as a
 * code, tags as a short list without repeats. Pure and client-safe, so the
 * forms, the import's preview and the services read the same rules.
 */

/** One tag (main-app's admin form cap). */
export const MAX_TAG_LENGTH = 50;
/** Tags on one record. */
export const MAX_TAGS = 20;
/** The longest note (main-app's CUSTOMER_NOTE_BODY_MAX). */
export const NOTE_BODY_MAX = 2000;
/** The longest payment terms a supplier may have, in days. */
export const MAX_PAYMENT_TERMS_DAYS = 365;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Lowercased, or null when it is not an address. */
export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  return EMAIL.test(email) ? email : null;
}

/**
 * The phone as E.164, read the way it was typed: international as written,
 * national for the address's country, else for the business's default.
 */
export function normalizePartyPhone(
  raw: unknown,
  options: { country?: string | null; defaultCountry?: string | null } = {},
): string | undefined {
  return normalizePhoneNumber(raw, {
    country: options.country ?? undefined,
    defaultCountry: options.defaultCountry ?? undefined,
  });
}

/** The country a stored E.164 number belongs to, or null. */
export function phoneCountry(e164: unknown): string | null {
  if (typeof e164 !== "string" || !e164.startsWith("+")) return null;
  return parsePhoneNumberFromString(e164)?.country ?? null;
}

/** A phone for the screen: international format ("+880 1711-223344"), or as stored. */
export function formatPartyPhone(e164: string | null | undefined): string {
  if (!e164) return "";
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? e164;
}

/** Trimmed, case-insensitively unique, capped; the first spelling of a tag wins. */
export function normalizeTags(input: unknown): string[] {
  const values = Array.isArray(input) ? input : typeof input === "string" ? input.split(",") : [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const tag = raw.trim().slice(0, MAX_TAG_LENGTH);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }
  return tags;
}

/** Tags already on the record first, then the new ones it lacks: never a replacement (main-app's mergeTags). */
export function mergeTags(existing: readonly string[] | undefined, added: readonly string[]): string[] {
  return normalizeTags([...(existing ?? []), ...added]);
}

export interface PartyAddressInput {
  street?: string | null;
  apartment?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

const ADDRESS_FIELDS = ["street", "apartment", "city", "state", "postalCode", "country"] as const;
const ADDRESS_LIMITS: Record<(typeof ADDRESS_FIELDS)[number], number> = {
  street: 200,
  apartment: 200,
  city: 100,
  state: 100,
  postalCode: 20,
  country: 2,
};

/**
 * The address to store, or null for "no address": every field trimmed and
 * clipped, the country read to its code. Throws on markup or control
 * characters (they never reach a receipt) and on a country nobody knows.
 */
export function normalizePartyAddress(input: PartyAddressInput | null | undefined): IPartyAddress | null {
  if (!input) return null;
  const address: IPartyAddress = {};
  for (const field of ADDRESS_FIELDS) {
    const raw = input[field];
    if (raw === undefined || raw === null) continue;
    const value = String(raw).trim();
    if (!value) continue;
    if (hasUnsafeAddressText(value)) throw new Error(`The address ${field} holds characters it cannot`);
    if (field === "country") {
      const code = countryCodeFor(value);
      if (!code) throw new Error("The address country is not one we know");
      address.country = code;
      continue;
    }
    address[field] = value.slice(0, ADDRESS_LIMITS[field]);
  }
  return Object.keys(address).length > 0 ? address : null;
}

/** The address on one line, for lists and receipts. */
export function formatPartyAddress(
  address: IPartyAddress | null | undefined,
  countryLabel?: (code: string) => string,
): string {
  if (!address) return "";
  const country = address.country ? (countryLabel ? countryLabel(address.country) : address.country) : "";
  return [address.street, address.apartment, address.city, address.state, address.postalCode, country]
    .map((part) => (part ?? "").trim())
    .filter(Boolean)
    .join(", ");
}
