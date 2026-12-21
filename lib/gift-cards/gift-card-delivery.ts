import "server-only";

import { desc, eq, like } from "drizzle-orm";
import { escapeLike } from "@/lib/access/pg-helpers";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isEmailDeliveryConfigured, readEmailDelivery, type EmailDeliveryOutcome } from "@/lib/email/email";
import { giftCardsForEmail, queueGiftCardCodeEmail } from "@/lib/gift-cards/gift-card-email";
import { resetGiftCardPin } from "@/lib/gift-cards/gift-cards";
import type { GiftCardDeliveryKind, GiftCardDeliveryRow, GiftCardDeliveryStatus } from "@/lib/gift-cards/gift-card-delivery-types";
import { requireId } from "@/lib/gift-cards/gift-card-store";
import { normalizeEmail } from "@/lib/parties/contact";
import { getDb } from "@/lib/pg/client";
import { emailDeliveries, giftCards } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * A gift card's emails (R10, G11): sending its code again from the card page,
 * and what became of every email about it.
 *
 * Every gift card email is an outbox row keyed `gift-card:<id>:<what>` — the
 * code when it was sold or issued (`issued`), each resend
 * (`resend:<user>:<key>`), each expiry reminder — so the card's delivery
 * history is read from the outbox alone, and never its content: the rows are
 * read without their html or text (the code, until they are sent).
 */

const KEY_PREFIX = (giftCardId: string) => `gift-card:${giftCardId}:`;

/** The most recent emails a card page lists. */
export const GIFT_CARD_DELIVERY_LIMIT = 50;

const idOf = (value: string): string => requireId(value);

function kindOf(dedupeKey: string, giftCardId: string): GiftCardDeliveryKind {
  const what = dedupeKey.slice(KEY_PREFIX(giftCardId).length);
  if (what === "issued") return "issued";
  if (what.startsWith("resend:")) return "resend";
  if (what.startsWith("expiry-reminder:")) return "expiry_reminder";
  return "other";
}

/** The card's emails, newest first: to whom, what, and whether the mail server took them. */
export async function giftCardDeliveries(giftCardId: string): Promise<GiftCardDeliveryRow[]> {
  const id = idOf(giftCardId);
  const rows = await getDb()
    // Never the html or text: an unsent gift card email still holds the code.
    .select({
      _id: emailDeliveries._id,
      to: emailDeliveries.to,
      status: emailDeliveries.status,
      dedupeKey: emailDeliveries.dedupeKey,
      createdAt: emailDeliveries.createdAt,
      sentAt: emailDeliveries.sentAt,
      lastError: emailDeliveries.lastError,
      hardBounce: emailDeliveries.hardBounce,
      attempts: emailDeliveries.attempts,
    })
    .from(emailDeliveries)
    .where(like(emailDeliveries.dedupeKey, `${escapeLike(KEY_PREFIX(id))}%`))
    .orderBy(desc(emailDeliveries.createdAt), desc(emailDeliveries._id))
    .limit(GIFT_CARD_DELIVERY_LIMIT);
  return rows.map((row) => ({
    id: String(row._id),
    kind: kindOf(row.dedupeKey ?? "", id),
    to: row.to,
    status: row.status as GiftCardDeliveryStatus,
    at: row.createdAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    error: row.status === "failed" || row.status === "retrying" ? (row.lastError ?? null) : null,
    hardBounce: Boolean(row.hardBounce),
    attempts: row.attempts ?? 0,
  }));
}

export interface ResendGiftCardEmailInput {
  giftCardId: string;
  /** Another address, saved on the card; absent: the card's own `recipientEmail`. */
  email?: string | null;
  /** Give the card a new random PIN and put it in the email: the old one is kept only as a hash. */
  newPin?: boolean;
  /** Who asks, and the Idempotency-Key they sent: one email per key. */
  actorId: string;
  idempotencyKey: string;
  settings?: ISettingsData;
}

export interface ResendGiftCardEmailResult {
  number: string;
  to: string;
  /** The address the card had before, when this resend saved a new one. */
  previousEmail: string | null;
  emailChanged: boolean;
  pinChanged: boolean;
  /** What became of the email: sent, still being tried, or failed. Never its content. */
  delivery: EmailDeliveryOutcome;
}

/**
 * Send a card's code again by email (`gift_cards.reveal`): to the card's
 * address or one the manager types, which is then saved on the card. The
 * email carries the code (stored on the card) and never the current PIN —
 * only its hash is kept — unless `newPin`, which gives the card a new random
 * PIN first and puts that in the email. A typed PIN is not taken: the
 * request's body is hashed into its idempotency record, and a short PIN is
 * found from a hash.
 *
 * One email per Idempotency-Key, by its dedupe key: a retry after the email
 * was queued (a lost answer, a request that died) sends nothing twice and
 * sets no second PIN — the PIN the queued email carries stays the card's.
 * Refused for a voided or blocked card, and when email is not set up.
 */
export async function resendGiftCardEmail(input: ResendGiftCardEmailInput): Promise<ResendGiftCardEmailResult> {
  const id = idOf(input.giftCardId);
  const settings = input.settings ?? await getSettingsLean();
  if (!isEmailDeliveryConfigured(settings)) throw new ConflictError("Email is not set up. Set it up in Settings → Email first.");

  const [card] = await getDb()
    .select({ _id: giftCards._id, number: giftCards.number, status: giftCards.status, recipientEmail: giftCards.recipientEmail, currency: giftCards.currency })
    .from(giftCards)
    .where(eq(giftCards._id, id))
    .limit(1);
  if (!card) throw new NotFoundError("Gift card");
  if (card.status === "void") throw new ConflictError("A voided gift card's code is not sent");
  if (card.status === "blocked") throw new ConflictError("This gift card is blocked. Unblock it before sending its code.");

  const typed = String(input.email ?? "").trim();
  const to = typed ? normalizeEmail(typed) : (card.recipientEmail ?? null);
  if (typed && !to) throw new ValidationError({ email: ["Enter an email address"] });
  if (!to) throw new ValidationError({ email: ["This card has no email address. Enter one."] });

  const dedupeKey = `${KEY_PREFIX(id)}resend:${input.actorId}:${input.idempotencyKey}`;
  const previousEmail = card.recipientEmail ?? null;
  const emailChanged = to !== previousEmail;

  // A retry of a resend whose email is already queued: its answer, not a second PIN.
  const [queued] = await getDb()
    .select({ _id: emailDeliveries._id, to: emailDeliveries.to })
    .from(emailDeliveries)
    .where(eq(emailDeliveries.dedupeKey, dedupeKey))
    .limit(1);
  if (queued) {
    const delivery = (await readEmailDelivery(String(queued._id))) ?? { jobId: String(queued._id), status: "queued" as const };
    return { number: card.number, to: queued.to, previousEmail: null, emailChanged: false, pinChanged: Boolean(input.newPin), delivery };
  }

  if (emailChanged) await getDb().update(giftCards).set({ recipientEmail: to.trim().toLowerCase() }).where(eq(giftCards._id, id));
  const pin = input.newPin ? (await resetGiftCardPin({ giftCardId: id })).pin : null;

  const [emailed] = await giftCardsForEmail([id]);
  if (!emailed) throw new NotFoundError("Gift card");
  const delivery = await queueGiftCardCodeEmail(pin ? { ...emailed, pin } : emailed, { to, currency: card.currency, settings, dedupeKey });
  return { number: card.number, to, previousEmail: emailChanged ? previousEmail : null, emailChanged, pinChanged: Boolean(pin), delivery };
}
