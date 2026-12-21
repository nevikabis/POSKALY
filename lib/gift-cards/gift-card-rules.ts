import { expiryAfterDays } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { GIFT_CARD_BOUNDS, type GiftCardCodeFormat, type GiftCardSettings } from "@/lib/settings/sections/gift-cards";

/**
 * Gift card rules with no database in sight: how a code is typed, stored and
 * printed, when a card can be spent, and how much of a sale cards and points
 * may pay. Client-safe: the till's dialogs read the same functions.
 */

/** Letters and digits a cashier does not misread: no 0/O, 1/I/L. */
export const GIFT_CARD_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const GIFT_CARD_DIGITS = "0123456789";

/** A code as typed or scanned → as stored: upper case, letters and digits only. */
export function normalizeGiftCardCode(input: unknown): string {
  return String(input ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 40);
}

/** A stored code in its printed form: the prefix, then the random part in groups. */
export function formatGiftCardCode(code: string, format: Pick<GiftCardCodeFormat, "groupSize" | "prefix">): string {
  const normalized = normalizeGiftCardCode(code);
  const prefix = format.prefix && normalized.startsWith(format.prefix) ? format.prefix : "";
  const body = normalized.slice(prefix.length);
  const groups = format.groupSize > 0 ? body.match(new RegExp(`.{1,${format.groupSize}}`, "g")) ?? [body] : [body];
  return [prefix, ...groups].filter(Boolean).join("-");
}

/** What a screen shows instead of a code. */
export function maskGiftCardCode(last4: string): string {
  return `•••• ${last4}`;
}

/** Every status a card can have (`gift_cards.status`). */
export const GIFT_CARD_STATUSES = ["active", "redeemed", "void", "expired", "blocked"] as const;
export type GiftCardStatus = (typeof GIFT_CARD_STATUSES)[number];
export type GiftCardStatusLike = GiftCardStatus;

/** Whether a card's date has passed, whatever its status (a spent or blocked card has a date too). */
export function giftCardPastExpiry(card: { expiresAt?: Date | string | null }, now = new Date()): boolean {
  return Boolean(card.expiresAt) && new Date(card.expiresAt!).getTime() <= now.getTime();
}

/**
 * A card's status as a reader should see it: an active card past its date is
 * expired. A blocked card stays blocked past its date (R2): the block is what
 * the cashier must see, and it is what a manager acts on.
 */
export function effectiveGiftCardStatus(card: { status: GiftCardStatusLike; expiresAt?: Date | string | null }, now = new Date()): GiftCardStatusLike {
  if (card.status === "active" && giftCardPastExpiry(card, now)) return "expired";
  return card.status;
}

/**
 * Whether a manager may void a card by hand (`gift_cards.void`): an unspent
 * live card with money on it, or a blocked card, spent or not (R2: a lost or
 * stolen card), while its date has not passed — a lapsed card's balance is
 * breakage (R7, when Settings → Gift cards books it), not something a void
 * moves to store credit.
 */
export function giftCardVoidableByHand(
  card: { status: GiftCardStatusLike; expiresAt?: Date | string | null; balance: number; redeemed?: number | null },
  now = new Date(),
): boolean {
  const status = effectiveGiftCardStatus(card, now);
  if (status === "blocked") return !giftCardPastExpiry(card, now);
  return status === "active" && (card.redeemed ?? 0) <= 0 && card.balance > 0;
}

/** Whether a manager may block a card (R2): one that can still be spent or reloaded, or be given money back. */
export function giftCardBlockable(card: { status: GiftCardStatusLike }): boolean {
  return card.status === "active" || card.status === "redeemed";
}

/**
 * Showing a card's code or giving it a new PIN (`gift_cards.reveal`, R3) asks
 * why, in this many characters; the reason goes into the activity log, never
 * the code or the PIN.
 */
export const GIFT_CARD_SECRET_REASON = { min: 3, max: 300 } as const;

/** Blocking or unblocking a card asks why, in at most this many characters. */
export const GIFT_CARD_BLOCK_REASON_MAX = 500;

/** A card's note (R12, G13: edited on its page), as the model keeps it. */
export const GIFT_CARD_NOTE_MAX = 500;

/** Extending a card's expiry by hand (R12, G13) asks why, in 3 to 500 characters. */
export const GIFT_CARD_EXTEND_REASON = { min: 3, max: 500 } as const;

/**
 * How long a card's PIN stays locked once guessed wrong too often (R12, G17):
 * 15 minutes, then an hour, then a day for every lock after, while the locks
 * come in a row — each within a day of the last one ending. A right PIN, a
 * new PIN or a quiet day starts again at 15 minutes. At five guesses a lock,
 * trying every four-digit PIN takes years, not the three weeks a flat 15
 * minutes allowed (waiting out the quiet day gives ten guesses a day at most).
 */
export const GIFT_CARD_PIN_LOCK_STEPS_MS = [15 * 60 * 1000, 60 * 60 * 1000, 24 * 60 * 60 * 1000] as const;
export const GIFT_CARD_PIN_LOCKOUT_MEMORY_MS = 24 * 60 * 60 * 1000;

/** The lock a card's PIN gets now, given the locks before it: until when, and its count in the row. */
export function giftCardPinLock(params: { lockouts?: number | null; lockedUntil?: Date | string | null; now: Date }): { until: Date; lockouts: number } {
  const lastEnded = params.lockedUntil ? new Date(params.lockedUntil).getTime() : Number.NaN;
  const inARow = params.now.getTime() - lastEnded < GIFT_CARD_PIN_LOCKOUT_MEMORY_MS ? Math.max(0, Math.trunc(Number(params.lockouts) || 0)) : 0;
  const step = GIFT_CARD_PIN_LOCK_STEPS_MS[Math.min(inARow, GIFT_CARD_PIN_LOCK_STEPS_MS.length - 1)]!;
  return { until: new Date(params.now.getTime() + step), lockouts: inARow + 1 };
}

/**
 * Why a card's expiry cannot move to `to` by hand (R12, G13), or null. Only
 * later: after now and after the date it has; a card that never expires has
 * nothing to extend. A void card is gone, and one breakage emptied (stored
 * `expired`) has had its balance booked as income: neither comes back this way.
 * A card past its date, or blocked, may (a holder's complaint; it stays blocked).
 */
export function giftCardExtensionProblem(
  card: { status: GiftCardStatusLike; expiresAt?: Date | string | null },
  to: Date,
  now: Date,
): string | null {
  if (card.status === "void") return "This gift card is void: its expiry cannot change";
  if (card.status === "expired") return "This gift card's balance was booked as expired: its expiry cannot change";
  if (!card.expiresAt) return "This gift card never expires";
  if (!(to.getTime() > now.getTime())) return "The new expiry must be after today";
  if (!(to.getTime() > new Date(card.expiresAt).getTime())) return "The new expiry must be later than the one the card has";
  if (to.getTime() - now.getTime() > (GIFT_CARD_BOUNDS.defaultExpiryDays.max + 1) * 24 * 60 * 60 * 1000) {
    return `The new expiry can be at most ${GIFT_CARD_BOUNDS.defaultExpiryDays.max} days away`;
  }
  return null;
}

/**
 * When a new card expires under the settings, or null for never: the end of
 * the business day `defaultExpiryDays` after the one it is sold on, in the
 * business's time zone (R7) — a card sold at 21:00 for 365 days is good
 * through the whole of its last day, not until 21:00 on it, and the same at
 * every till whatever zone the server keeps. Cards sold before keep the date
 * they were given.
 */
export function giftCardExpiry(settings: Pick<GiftCardSettings, "defaultExpiryDays">, now: Date, timeZone: string): Date | null {
  if (!(settings.defaultExpiryDays > 0)) return null;
  return expiryAfterDays(now, settings.defaultExpiryDays, timeZone);
}

/**
 * A reloaded card's date (R7): with `reloadExtendsExpiry`, the later of the
 * one it has and the one a card sold now would get — a reload never shortens
 * a card's life, and a card that never expires stays so. With the business's
 * cards set never to expire (0 days), a reload makes the card never expire.
 * The reload's update (gift-cards.ts) computes the same in the database.
 */
export function giftCardReloadExpiry(
  current: Date | string | null | undefined,
  settings: Pick<GiftCardSettings, "defaultExpiryDays" | "reloadExtendsExpiry">,
  now: Date,
  timeZone: string,
): Date | null {
  const kept = current ? new Date(current) : null;
  if (!settings.reloadExtendsExpiry || !kept) return kept;
  const fresh = giftCardExpiry(settings, now, timeZone);
  if (!fresh) return null;
  return fresh.getTime() > kept.getTime() ? fresh : kept;
}

/**
 * The last instant a reminder looks ahead to (R7): cards that expire by the
 * end of the business day `expiryReminderDays` from today are reminded, or
 * null when reminders are off (0).
 */
export function giftCardReminderHorizon(settings: Pick<GiftCardSettings, "expiryReminderDays">, now: Date, timeZone: string): Date | null {
  if (!(settings.expiryReminderDays > 0)) return null;
  return expiryAfterDays(now, settings.expiryReminderDays, timeZone);
}

/** Why an amount cannot go on a card (sold or reloaded), or null. */
export function giftCardAmountProblem(
  amount: number,
  settings: Pick<GiftCardSettings, "minValue" | "maxValue">,
  currency: string,
  options: { balance?: number } = {},
): string | null {
  const value = quantizeToCurrency(Number(amount), currency);
  if (!Number.isFinite(value) || value <= 0) return "Enter the amount for the gift card";
  if (value < settings.minValue) return `A gift card is sold for at least ${settings.minValue} ${currency}`;
  const after = quantizeToCurrency((options.balance ?? 0) + value, currency);
  if (after > settings.maxValue) {
    return options.balance
      ? `A gift card holds at most ${settings.maxValue} ${currency} (it holds ${options.balance} ${currency} now)`
      : `A gift card holds at most ${settings.maxValue} ${currency}`;
  }
  return null;
}

/**
 * The most new gift cards one sale sells (a reload is not a new card): each is
 * minted one by one inside the sale's transaction, so a sale stays short.
 */
export const MAX_GIFT_CARDS_PER_SALE = 50;

/** Σ of a sale's gift card lines (no tax and no discount on them, so their amount). */
export function giftCardLinesTotal(lines: ReadonlyArray<{ kind: string; amount: number; saleDiscount?: number }>, currency: string): number {
  return quantizeToCurrency(
    lines.filter((line) => line.kind === "gift_card").reduce((sum, line) => sum + line.amount - (line.saleDiscount || 0), 0),
    currency,
  );
}

/**
 * The tenders that spend a balance the business owes a customer: none may buy
 * a gift card (R5, G6: store credit too — else a refund to store credit, or
 * credit given by hand, turns into a card anyone may spend, or into cash on
 * the card's return).
 */
export const BALANCE_TENDERS = ["loyalty", "gift_card", "store_credit"] as const;

/**
 * Whether a tender spends a customer's balance: a `BALANCE_TENDERS` kind, or
 * an exchange's refund (an "Other" payment carrying the return,
 * `meta.exchangeReturnId`: the customer's advance in the books).
 */
export function isBalanceTender(tender: { method: string; meta?: Record<string, unknown> | null }): boolean {
  if ((BALANCE_TENDERS as readonly string[]).includes(tender.method)) return true;
  return typeof tender.meta?.exchangeReturnId === "string";
}

/**
 * What points, gift cards, store credit and an exchange's refund may pay of a
 * sale (its total less its gift card lines — none of them buys a card), and
 * what they pay now.
 */
export function balanceTendersFit(
  sale: {
    total: number;
    lines: ReadonlyArray<{ kind: string; amount: number; saleDiscount?: number }>;
    tenders: ReadonlyArray<{ method: string; amount: number; meta?: Record<string, unknown> | null }>;
  },
  currency: string,
): { payable: number; paid: number; fits: boolean } {
  const payable = quantizeToCurrency(Math.max(0, sale.total - giftCardLinesTotal(sale.lines, currency)), currency);
  const paid = quantizeToCurrency(
    sale.tenders.filter(isBalanceTender).reduce((sum, tender) => sum + tender.amount, 0),
    currency,
  );
  return { payable, paid, fits: paid <= payable + 1e-9 };
}
