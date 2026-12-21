import "server-only";

import { and, asc, eq, gt, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { sameInstant } from "@/lib/access/pg-helpers";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { isEmailDeliveryConfigured, sendEmailWithOutcome } from "@/lib/email/email";
import { giftCardExpiryReminderEmail } from "@/lib/gift-cards/gift-card-email";
import { giftCardReminderHorizon } from "@/lib/gift-cards/gift-card-rules";
import { expireGiftCardBalance, readGiftCardSettings, type ExpiringGiftCard } from "@/lib/gift-cards/gift-cards";
import { toCardRecord, type GiftCardRecord } from "@/lib/gift-cards/gift-card-store";
import { quantizeToCurrency } from "@/lib/intl/money";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import { customers, giftCards } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * Gift card expiry, every day (gift card audit R7, cron `gift-card-expiry`):
 *
 * - **Reminder.** A card with money on it that expires within Settings → Gift
 *   cards "Remind the holder" days (0 = never) is emailed once for that date
 *   (`expiryReminderFor` on the card, and the outbox's dedupe key) to the
 *   address its code was sent to, else its buyer's: number, last four,
 *   balance and last day, in the business's language. Never the code or PIN.
 * - **Breakage**, only while "Book expired cards as income" is on (off by
 *   default: the owner's accountant decides). Each card past its date with
 *   money left, not blocked and not void, is emptied by
 *   `expireGiftCardBalance`: an `expire` row and Dr gift card liability / Cr
 *   gift card breakage, so the books and Σ card balances stay equal.
 * - **Neither** while gift cards are switched off (2026-10-27).
 *
 * Safe to run twice, or two at once: a reminder is claimed by its key, a card
 * by a conditional update on its balance and date. Works in batches by id,
 * so a card that cannot move now (changed meanwhile) never holds up the rest.
 */

export const GIFT_CARD_EXPIRY_BATCH = 200;
/** Batches per kind per run: a backlog bigger than this goes on the next run. */
export const GIFT_CARD_EXPIRY_MAX_BATCHES = 50;

export interface GiftCardExpiryResult {
  reminders: number;
  expired: number;
  /** Σ what the expired cards held, per currency. */
  breakage: Record<string, number>;
}

interface RunOptions {
  now?: Date;
  batchSize?: number;
  maxBatches?: number;
  settings?: ISettingsData;
}

type ReminderCard = Pick<GiftCardRecord, "_id" | "number" | "last4" | "balance" | "currency" | "expiresAt" | "recipientEmail" | "customerId">;

const settingsOf = async (options: RunOptions): Promise<ISettingsData> => options.settings ?? await getSettingsLean();

export async function runGiftCardExpiry(options: RunOptions = {}): Promise<GiftCardExpiryResult> {
  const settings = await settingsOf(options);
  const run = { ...options, settings };
  const { giftCards: rules } = await readGiftCardSettings(settings);
  // Gift cards switched off (2026-10-27): no holder can use a card, so none is
  // reminded or emptied; switching on gives the cards back the days they were off.
  if (!rules.featureEnabled) return { reminders: 0, expired: 0, breakage: {} };
  const breakage = rules.breakageOnExpiry ? await expireGiftCards(run) : { expired: 0, breakage: {} };
  const reminders = await sendGiftCardExpiryReminders(run);
  return { reminders, ...breakage };
}

/** The reminders due now; how many cards were reminded. */
export async function sendGiftCardExpiryReminders(options: RunOptions = {}): Promise<number> {
  const now = options.now ?? new Date();
  const settings = await settingsOf(options);
  const { giftCards: rules, timeZone } = await readGiftCardSettings(settings);
  const horizon = giftCardReminderHorizon(rules, now, timeZone);
  if (!horizon || !isEmailDeliveryConfigured(settings)) return 0;
  const t = notificationTranslator(settings.general?.defaultLanguage);
  const batchSize = options.batchSize ?? GIFT_CARD_EXPIRY_BATCH;
  let after: string | null = null;
  let reminded = 0;
  for (let batch = 0; batch < (options.maxBatches ?? GIFT_CARD_EXPIRY_MAX_BATCHES); batch += 1) {
    const cards: ReminderCard[] = (
      await getDb()
        .select({
          _id: giftCards._id,
          number: giftCards.number,
          last4: giftCards.last4,
          balance: giftCards.balance,
          currency: giftCards.currency,
          expiresAt: giftCards.expiresAt,
          recipientEmail: giftCards.recipientEmail,
          customerId: giftCards.customerId,
        })
        .from(giftCards)
        .where(
          and(
            eq(giftCards.status, "active"),
            gt(giftCards.balance, 0),
            gt(giftCards.expiresAt, now),
            lte(giftCards.expiresAt, horizon),
            // Not yet reminded for this date: a card whose date moved on is reminded again.
            sql`${giftCards.expiryReminderFor} is distinct from ${giftCards.expiresAt}`,
            ...(after ? [gt(giftCards._id, after)] : []),
          ),
        )
        .orderBy(asc(giftCards._id))
        .limit(batchSize)
    ).map((row) => toCardRecord(row) as ReminderCard);
    if (cards.length === 0) break;
    after = cards[cards.length - 1]!._id;
    const buyers = cards.filter((card) => !card.recipientEmail && card.customerId).map((card) => card.customerId!);
    const emails = new Map(
      buyers.length
        ? (await getDb().select({ _id: customers._id, email: customers.email }).from(customers).where(inArray(customers._id, buyers))).map(
            (row) => [String(row._id), row.email ?? undefined] as const,
          )
        : [],
    );
    for (const card of cards) {
      const to = card.recipientEmail || (card.customerId ? emails.get(String(card.customerId)) : undefined);
      if (!to) continue;
      const expiresAt = new Date(card.expiresAt!);
      const email = giftCardExpiryReminderEmail({ ...card, expiresAt }, settings, t);
      const outcome = await sendEmailWithOutcome({
        to,
        subject: email.subject,
        html: email.html,
        settings,
        category: "gift_card_reminder",
        // A run that died after the send and before the mark finds the email here and sends nothing twice.
        dedupeKey: `gift-card:${String(card._id)}:expiry-reminder:${expiresAt.toISOString()}`,
      });
      if (!outcome.sent) continue;
      await getDb()
        .update(giftCards)
        .set({ expiryReminderFor: expiresAt })
        .where(and(eq(giftCards._id, card._id), sameInstant(giftCards.expiresAt, expiresAt)));
      reminded += 1;
    }
    if (cards.length < batchSize) break;
  }
  return reminded;
}

/** Breakage now, whatever the switch says (the caller checks it); the cards emptied and what they held. */
export async function expireGiftCards(options: RunOptions = {}): Promise<{ expired: number; breakage: Record<string, number> }> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? GIFT_CARD_EXPIRY_BATCH;
  const context = createSystemAuditContext();
  const breakage: Record<string, number> = {};
  let after: string | null = null;
  let expired = 0;
  for (let batch = 0; batch < (options.maxBatches ?? GIFT_CARD_EXPIRY_MAX_BATCHES); batch += 1) {
    // A blocked card is a manager's to decide (unblock or void), never breakage; a void one holds nothing.
    const cards: ExpiringGiftCard[] = (
      await getDb()
        .select({
          _id: giftCards._id,
          number: giftCards.number,
          balance: giftCards.balance,
          currency: giftCards.currency,
          expiresAt: giftCards.expiresAt,
          locationId: giftCards.locationId,
        })
        .from(giftCards)
        .where(
          and(
            inArray(giftCards.status, ["active", "redeemed"]),
            gt(giftCards.balance, 0),
            isNotNull(giftCards.expiresAt),
            lte(giftCards.expiresAt, now),
            ...(after ? [gt(giftCards._id, after)] : []),
          ),
        )
        .orderBy(asc(giftCards._id))
        .limit(batchSize)
    ).map((row) => toCardRecord(row) as ExpiringGiftCard);
    if (cards.length === 0) break;
    after = cards[cards.length - 1]!._id;
    for (const card of cards) {
      const row = await expireGiftCardBalance({ card, now });
      if (!row) continue;
      expired += 1;
      breakage[row.currency] = quantizeToCurrency((breakage[row.currency] ?? 0) + row.amount, row.currency);
      await audit(context, {
        action: "STATUS_CHANGE",
        resource: "giftCard",
        resourceId: row.giftCardId,
        resourceName: row.cardNumber,
        changes: {
          before: { status: "active", balance: row.amount },
          after: { status: "expired", balance: 0 },
          summary: `Gift card ${row.cardNumber} expired with ${row.amount} ${row.currency} on it: booked as gift card breakage`,
        },
        metadata: { amount: row.amount, currency: row.currency, expiresAt: card.expiresAt ? new Date(card.expiresAt).toISOString() : null },
      });
    }
    if (cards.length < batchSize) break;
  }
  return { expired, breakage };
}
