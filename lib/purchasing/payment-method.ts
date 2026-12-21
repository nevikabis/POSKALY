import "server-only";

import { messages } from "@/lib/i18n/messages";

/**
 * Whether a supplier payment's method words say cash. The form offers the
 * methods in the reader's language ("নগদ", "Espèces", "Bar"), so the English
 * word alone sent a cash payment typed in Bangla to the bank: each locale's
 * own word for the cash method counts too.
 */
const CASH_WORDS = new Set(
  Object.values(messages)
    .map((dictionary) => (dictionary as { purchasing?: { payments?: { methods?: { cash?: unknown } } } }).purchasing?.payments?.methods?.cash)
    .filter((word): word is string => typeof word === "string" && word.trim().length > 0)
    .map((word) => word.trim().toLocaleLowerCase()),
);

export function saysCash(method: string | null | undefined): boolean {
  const words = method?.trim();
  if (!words) return false;
  return /cash/i.test(words) || CASH_WORDS.has(words.toLocaleLowerCase());
}
