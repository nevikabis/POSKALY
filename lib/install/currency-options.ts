import { isoCurrencyOptions } from "@/lib/intl/iso-currencies";

/**
 * The installer's currency picker: every currency the payload accepts
 * (`isIsoCurrencyCode`), named in the buyer's language and searchable by its
 * English name. Built on the server, where the Intl data is.
 */
export function installCurrencyOptions(
  locale: string,
): { value: string; label: string; keywords: string }[] {
  return isoCurrencyOptions(locale);
}
