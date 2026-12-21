import "server-only";

import { randomBytes, randomInt, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { GIFT_CARD_ALPHABET, GIFT_CARD_DIGITS } from "@/lib/gift-cards/gift-card-rules";
import type { GiftCardCodeFormat } from "@/lib/settings/sections/gift-cards";

const scrypt = promisify(scryptCallback) as (secret: string, salt: Buffer, keylen: number) => Promise<Buffer>;

/**
 * A new card's code: the prefix, then `length` characters drawn uniformly
 * (`randomInt`, no modulo bias) from the charset. 16 alphanumeric characters
 * are 80 bits; a code is never guessed, and lookups are rate-limited besides.
 * Normalised form (no separators), as the card stores it.
 */
export function generateGiftCardCode(format: GiftCardCodeFormat): string {
  const alphabet = format.charset === "numeric" ? GIFT_CARD_DIGITS : GIFT_CARD_ALPHABET;
  let body = "";
  for (let i = 0; i < format.length; i += 1) body += alphabet[randomInt(alphabet.length)];
  // A numeric code never starts with 0: a spreadsheet would eat it.
  if (format.charset === "numeric" && body.startsWith("0")) body = `${randomInt(1, 10)}${body.slice(1)}`;
  return `${format.prefix}${body}`;
}

/** A random PIN for a card that needs one: `length` digits (Settings → Gift cards → `pinLength`, R12), four by default. */
export function generateGiftCardPin(length = 4): string {
  const digits = Math.min(8, Math.max(4, Math.trunc(length) || 4));
  return String(randomInt(0, 10 ** digits)).padStart(digits, "0");
}

export const GIFT_CARD_PIN_PATTERN = /^\d{4,8}$/;

/** `salt:hash`, scrypt — the PIN is never stored as typed. */
export async function hashGiftCardPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${(await scrypt(pin, salt, 32)).toString("hex")}`;
}

export async function verifyGiftCardPin(pin: string, stored: string | null | undefined): Promise<boolean> {
  if (!stored || !GIFT_CARD_PIN_PATTERN.test(pin)) return false;
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(pin, Buffer.from(saltHex, "hex"), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
