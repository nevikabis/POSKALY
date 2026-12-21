import { businessDay } from "@/lib/dates/business-time";
import { effectiveGiftCardStatus, type GiftCardStatusLike } from "@/lib/gift-cards/gift-card-rules";
import type { GiftCardSource } from "@/lib/gift-cards/gift-card-issue";

/**
 * A line of the /gift-cards CSV (R9): number, last four, status, currency,
 * initial value, balance, buyer, issued, expires. NEVER a code or a PIN: the
 * line is built from these fields alone, so a code on the object passed in
 * never reaches the file. Runtime-free (lib/gift-cards/gift-card-export.ts
 * reads the cards).
 */

export const GIFT_CARD_EXPORT_HEADERS = ["Number", "Last Four", "Status", "Currency", "Initial Value", "Balance", "Buyer", "Issued", "Expires"] as const;

export interface GiftCardExportDoc {
  number: string;
  last4: string;
  status: GiftCardStatusLike;
  currency: string;
  initialValue: number;
  balance: number;
  issuedAt: Date | string;
  expiresAt?: Date | string | null;
  source?: GiftCardSource;
}

/**
 * The buyer is the customer's name; a card sold at the till to nobody named
 * was a walk-in's, one issued or imported with nobody named has no buyer.
 * The status is read from the date as the list shows it (an active card past
 * its date is expired). Days are business days; a card that never expires
 * leaves Expires empty.
 */
export function giftCardExportRow(card: GiftCardExportDoc, buyer: string | null, timezone: string, now = new Date()): Array<string | number> {
  return [
    card.number,
    card.last4,
    effectiveGiftCardStatus(card, now),
    card.currency,
    card.initialValue,
    card.balance,
    buyer || ((card.source ?? "sale") === "sale" ? "Walk-in" : ""),
    businessDay(new Date(card.issuedAt), timezone),
    card.expiresAt ? businessDay(new Date(card.expiresAt), timezone) : "",
  ];
}
