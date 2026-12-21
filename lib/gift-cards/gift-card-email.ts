import "server-only";

import { resolveTimeZone } from "@/lib/dates/business-time";
import { brandedEmailHtml, emailRowsHtml } from "@/lib/email/email-layout";
import { escapeHtml } from "@/lib/email/escape-html";
import { and, inArray, ne } from "drizzle-orm";
import { isEmailDeliveryConfigured, queueEmailWithEvidence, sendEmailWithOutcome, type EmailDeliveryOutcome } from "@/lib/email/email";
import { formatGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import { peekMintedGiftCards, type MintedGiftCard } from "@/lib/gift-cards/gift-cards";
import { idOrNull, type GiftCardRecord, type GiftCardSale } from "@/lib/gift-cards/gift-card-store";
import { formatCurrency } from "@/lib/intl/money";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import { giftCards } from "@/lib/pg/schema";
import { normalizeGiftCardSettings } from "@/lib/settings/sections/gift-cards";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * A new gift card's code by email, when the buyer gave an address on its
 * line (after the sale committed; a failure never touches the sale). L1
 * sends it; N1 owns the template: the business's logo and name, the card's
 * number, code, PIN, balance and expiry, in the business's language (the
 * recipient is not an account with one of their own).
 *
 * The code and PIN come from the sale's in-process stash; a card the stash
 * does not hold (this process restarted, or another instance wrote the sale)
 * is read from the card itself (R10: the code is stored on it). Its PIN is
 * not — only a hash is kept — so that email goes without it and says the shop
 * can give a new one.
 *
 * The email outbox keeps the message to retry it — the one place a code is
 * stored outside its card — until it is sent (a sent email keeps no content)
 * or, failing, for a week (N1's housekeeping clears it after).
 */
export async function sendGiftCardEmails(sale: Pick<GiftCardSale, "_id" | "lines" | "currency">, options: { settings?: ISettingsData } = {}): Promise<number> {
  // Minted cards only: a reloaded card keeps the code it was sold (and emailed) with.
  const lines = sale.lines.filter((entry) => entry.kind === "gift_card" && entry.giftCard?.recipientEmail && !entry.giftCard.reloadCardId);
  if (lines.length === 0) return 0;
  const settings = options.settings ?? await getSettingsLean();
  if (!isEmailDeliveryConfigured(settings)) return 0;
  const t = notificationTranslator(settings.general?.defaultLanguage);
  const byCard = new Map<string, EmailedGiftCard>(peekMintedGiftCards(String(sale._id)).map((card) => [card.giftCardId, card]));
  const missing = lines.flatMap((line) => line.giftCard?.cards ?? []).map((entry) => String(entry.giftCardId)).filter((id) => !byCard.has(id));
  for (const card of await giftCardsForEmail(missing)) byCard.set(card.giftCardId, card);
  let sent = 0;
  for (const line of lines) {
    for (const entry of line.giftCard?.cards ?? []) {
      const card = byCard.get(String(entry.giftCardId));
      if (!card) continue;
      const email = giftCardEmail(card, sale.currency, settings, t);
      const outcome = await sendEmailWithOutcome({
        to: line.giftCard!.recipientEmail!,
        subject: email.subject,
        html: email.html,
        settings,
        category: "gift_card",
        dedupeKey: `gift-card:${card.giftCardId}:issued`,
      });
      if (outcome.sent) sent += 1;
    }
  }
  return sent;
}

/**
 * A card to email: its code, and its PIN when this process still holds it
 * (`pinWithheld`: the card has a PIN the email cannot carry).
 */
export type EmailedGiftCard = MintedGiftCard & { pinWithheld?: boolean };

/**
 * Cards read back from the database for their email (R10): the stored code,
 * the balance now, and no PIN (only its hash is kept). A voided card is not
 * emailed. The code goes nowhere but into the email.
 */
export async function giftCardsForEmail(giftCardIds: string[]): Promise<EmailedGiftCard[]> {
  const ids = giftCardIds.map((id) => idOrNull(id)).filter((id): id is string => id !== null);
  if (ids.length === 0) return [];
  const cards = await getDb()
    .select({ _id: giftCards._id, number: giftCards.number, code: giftCards.code, balance: giftCards.balance, expiresAt: giftCards.expiresAt, hasPin: giftCards.hasPin })
    .from(giftCards)
    .where(and(inArray(giftCards._id, ids), ne(giftCards.status, "void")));
  return cards
    .filter((card) => card.code)
    .map((card) => ({
      giftCardId: String(card._id),
      number: card.number,
      code: card.code!,
      pin: null,
      pinWithheld: Boolean(card.hasPin),
      amount: card.balance,
      expiresAt: card.expiresAt ? new Date(card.expiresAt).toISOString() : null,
    }));
}

/**
 * A card's code sent again from its page (R10, lib/gift-cards/gift-card-delivery.ts):
 * the same template, in the gift card category (housekeeping clears the code
 * from one that failed after a week), under the resend's own dedupe key; what
 * became of it.
 */
export async function queueGiftCardCodeEmail(
  card: EmailedGiftCard,
  params: { to: string; currency: string; settings: ISettingsData; dedupeKey: string },
): Promise<EmailDeliveryOutcome> {
  const email = giftCardEmail(card, params.currency, params.settings);
  return queueEmailWithEvidence({
    to: params.to,
    subject: email.subject,
    html: email.html,
    settings: params.settings,
    category: "gift_card",
    dedupeKey: params.dedupeKey,
  });
}

/** A card's last day, on the business's calendar: its date is the end of that day there (R7). */
function giftCardDate(value: Date | string, settings: ISettingsData, t: NotificationTranslator): string {
  return new Intl.DateTimeFormat(t.locale, { dateStyle: "long", timeZone: resolveTimeZone(settings.general?.timezone) }).format(new Date(value));
}

/** What an expiry reminder names of a card: never its code or PIN. */
export type GiftCardReminderCard = Pick<GiftCardRecord, "number" | "last4" | "balance" | "currency"> & { expiresAt: Date };

/**
 * The expiry reminder (R7, the daily job in lib/gift-cards/gift-card-expiry.ts):
 * the card's number, last four, balance and last day, in the business's
 * language (the holder is not an account with one of their own). It carries
 * NO code and NO PIN — a reminder is not a way to get a card's secret, and the
 * outbox keeps nothing worth stealing.
 */
export function giftCardExpiryReminderEmail(
  card: GiftCardReminderCard,
  settings: ISettingsData,
  t: NotificationTranslator = notificationTranslator(settings.general?.defaultLanguage),
): { subject: string; html: string } {
  const business = settings.general?.storeName?.trim() || "";
  const date = giftCardDate(card.expiresAt, settings, t);
  const balance = formatCurrency(card.balance, card.currency);
  const rows: Array<readonly [string, string]> = [
    [t("emails.giftCard.card", "Card"), card.number],
    [t("emails.giftCard.lastFour", "Code ends in"), card.last4],
    [t("emails.giftCard.balance", "Balance"), balance],
    [t("emails.giftCard.validUntil", "Valid until"), date],
  ];
  return {
    subject: t("emails.giftCard.reminderSubject", "Your {business} gift card expires on {date}", { business, date }),
    html: brandedEmailHtml({
      settings,
      t,
      title: t("emails.giftCard.reminderTitle", "Your gift card expires soon"),
      paragraphs: [
        t("emails.giftCard.reminderIntro", "Your {business} gift card {number} still holds {balance}. Spend it by the end of {date}.", {
          business,
          number: card.number,
          balance,
          date,
        }),
      ],
      bodyHtml: emailRowsHtml(rows),
      note: t("emails.giftCard.reminderNote", "This email does not include the card's code. Use the card or the email you received it in."),
    }),
  };
}

/** The gift card email's subject and body, in `t`'s language. */
export function giftCardEmail(
  card: EmailedGiftCard,
  currency: string,
  settings: ISettingsData,
  t: NotificationTranslator = notificationTranslator(settings.general?.defaultLanguage),
): { subject: string; html: string } {
  const format = normalizeGiftCardSettings((settings as { giftCards?: unknown }).giftCards).codeFormat;
  const business = settings.general?.storeName?.trim() || "";
  const code = formatGiftCardCode(card.code, format);
  const rows: Array<readonly [string, string] | readonly [string, string, "html"]> = [
    [t("emails.giftCard.card", "Card"), card.number],
    [t("emails.giftCard.code", "Code"), `<strong style="font-size:18px;letter-spacing:2px">${escapeHtml(code)}</strong>`, "html"],
    ...(card.pin ? [[t("emails.giftCard.pin", "PIN"), `<strong>${escapeHtml(card.pin)}</strong>`, "html"] as const] : []),
    [t("emails.giftCard.balance", "Balance"), formatCurrency(card.amount, currency)],
    ...(card.expiresAt
      ? [[t("emails.giftCard.validUntil", "Valid until"), giftCardDate(card.expiresAt, settings, t)] as const]
      : [[t("emails.giftCard.validUntil", "Valid until"), t("emails.giftCard.noExpiry", "No expiry")] as const]),
  ];
  const title = t("emails.giftCard.title", "Your {business} gift card", { business });
  return {
    subject: t("emails.giftCard.subject", "Your {business} gift card — {number}", { business, number: card.number }),
    html: brandedEmailHtml({
      settings,
      t,
      title,
      paragraphs: [
        t("emails.giftCard.intro", "Here is your gift card. Show the code at the counter to pay with it, all at once or a little at a time."),
        // R10: only the PIN's hash is kept, so an email written from the card cannot carry it.
        ...(card.pinWithheld && !card.pin
          ? [t("emails.giftCard.pinWithheld", "This card has a PIN, which this email does not include. Ask {business} for a new PIN when you use the card.", { business })]
          : []),
      ],
      bodyHtml: emailRowsHtml(rows),
      note: t("emails.giftCard.keepSafe", "Keep the code safe: whoever has it can spend the card."),
    }),
  };
}

/**
 * A card issued from the back office (R6), by email to the address the
 * issuer gave, once it committed (`issueGiftCard`). The same template as a
 * sold card's; whether it was sent.
 */
export async function sendIssuedGiftCardEmail(card: MintedGiftCard, to: string, currency: string, settings: ISettingsData): Promise<boolean> {
  if (!isEmailDeliveryConfigured(settings)) return false;
  const email = giftCardEmail(card, currency, settings);
  const outcome = await sendEmailWithOutcome({
    to,
    subject: email.subject,
    html: email.html,
    settings,
    category: "gift_card",
    dedupeKey: `gift-card:${card.giftCardId}:issued`,
  });
  return outcome.sent;
}
