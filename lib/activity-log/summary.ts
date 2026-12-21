/**
 * An Activity Log entry's "What happened" line in the viewer's language.
 *
 * A row's `summary` is an English sentence written when the event happened, and
 * a reader in Dhaka, Cairo or Lyon should not have to read English. So a writer
 * may also store `summaryKey` — a message under `activityLog.summaries.` — and
 * the `summaryValues` it fills in. The sheet renders that message in the
 * viewer's locale, numbers in the viewer's format and money as every screen
 * writes it.
 *
 * Rows written before (or by a writer that names no key) still read in the
 * viewer's language: their record type, name and action make the line, and the
 * English sentence stays under it as recorded, because it may carry an amount
 * or a reason nothing else holds.
 *
 * Runtime-free, so the server's writer and the client's list share it.
 */

import { ACTIVITY_LABELS_NAMESPACE } from "@/lib/activity-log/labels";
import { formatCurrency } from "@/lib/intl/money";

// The keys below are built at runtime, so the i18n prune keeps them by prefix:
// i18n-prefix: activityLog.summaries.

/** An amount of money in its own currency, written by `formatCurrency`. */
export interface SummaryMoney {
  money: number;
  currency: string;
}

export type SummaryValue = string | number | SummaryMoney;
export type SummaryValues = Record<string, SummaryValue>;

/** A summary message's id: lower camel case, the shape of every other key. */
export const SUMMARY_KEY_PATTERN = /^[a-z][A-Za-z0-9]*$/;

export const summaryMessageKey = (key: string) =>
  `${ACTIVITY_LABELS_NAMESPACE}.summaries.${key}`;

const isMoney = (value: unknown): value is SummaryMoney =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as SummaryMoney).money === "number" &&
  typeof (value as SummaryMoney).currency === "string";

/**
 * The values a message is filled with. Money becomes text as every screen
 * writes it (`formatCurrency`); a number stays a number, so a plural
 * (`{count, plural, ...}`) can still choose its form and format it.
 */
export function formatSummaryValues(
  values: Record<string, unknown> | undefined,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(values ?? {})) {
    if (isMoney(value)) out[name] = formatCurrency(value.money, value.currency);
    else if (typeof value === "number" || typeof value === "string") out[name] = value;
  }
  return out;
}
