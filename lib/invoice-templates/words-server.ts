import "server-only";

import { QUOTATION_STATUSES, type QuotationListStatus } from "@/lib/sales/quotations/quotation-types";
import { SALE_CHANNELS, SALE_PAYMENT_STATUSES } from "@/lib/sales/sale-types";
import { messagesFor } from "@/lib/i18n/messages";
import { isRecord } from "@/lib/utils";
import { FIELD_KEYS, ITEM_FIELD_KEYS } from "./field-keys";
import { resolveTemplateLocale } from "./locale";
import { PRINT_TEXT_KEYS, RECEIPT_WORD_KEYS, type PrintWords } from "./words";

/**
 * A template's printed words in its language (D-P13), read from the locale
 * files (each merged over English, so nothing is ever missing):
 * `invoiceTemplates.print.*` for the builder's own words, `pos.receipt.*`
 * and `pos.tenders.*` for the till's, which the standard receipt shares.
 *
 * i18n-prefix: invoiceTemplates.print.
 * i18n-prefix: pos.receipt.
 * i18n-prefix: pos.tenders.
 */

function at(tree: unknown, path: string): unknown {
  let node = tree;
  for (const part of path.split(".")) {
    if (!isRecord(node)) return undefined;
    node = node[part];
  }
  return node;
}

function word(tree: unknown, path: string): string {
  const value = at(tree, path);
  return typeof value === "string" ? value : "";
}

function pick<K extends string>(tree: unknown, prefix: string, keys: readonly K[]): Record<K, string> {
  return Object.fromEntries(keys.map((key) => [key, word(tree, `${prefix}${key}`)])) as Record<K, string>;
}

export function printWords(locale: string | null | undefined): PrintWords {
  const resolved = resolveTemplateLocale(locale);
  const tree = messagesFor(resolved);
  const tenders = at(tree, "pos.tenders");
  return {
    locale: resolved,
    fields: pick(tree, "invoiceTemplates.print.fields.", [...FIELD_KEYS, ...ITEM_FIELD_KEYS]),
    paymentStatus: pick(tree, "invoiceTemplates.print.paymentStatus.", SALE_PAYMENT_STATUSES),
    channel: pick(tree, "invoiceTemplates.print.channel.", SALE_CHANNELS),
    quoteStatus: pick<QuotationListStatus>(tree, "invoiceTemplates.print.quoteStatus.", [...QUOTATION_STATUSES, "expired"]),
    // A tender kind's name; its description (`cashDesc`) is not printed.
    tenders: Object.fromEntries(
      Object.entries(isRecord(tenders) ? tenders : {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string" && !entry[0].endsWith("Desc"),
      ),
    ),
    receipt: pick(tree, "pos.receipt.", RECEIPT_WORD_KEYS),
    text: pick(tree, "invoiceTemplates.print.text.", PRINT_TEXT_KEYS),
  };
}
