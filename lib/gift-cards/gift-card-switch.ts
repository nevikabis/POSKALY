import "server-only";

import { and, gt, inArray, isNotNull } from "drizzle-orm";
import { ApiError } from "@/lib/api/errors";
import { addDays, businessDay, dayEnd } from "@/lib/dates/business-time";
import { giftCards } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { giftCardsSwitchedOn, normalizeGiftCardSettings } from "@/lib/settings/sections/gift-cards";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Settings → Gift cards → Gift cards (2026-10-27): the one switch for the
 * whole feature.
 *
 * Off, gift cards are hidden everywhere (the menu, the pages, the till, the
 * product kind, the customer tab, the report) and the server refuses every
 * gift card route but the count Settings reads (`assertGiftCardsOn`). No card
 * is sold, reloaded or spent; what the cards hold stays on them and stays
 * owed in the books. Two things still move money back to a customer: a return
 * of a sale a card paid for puts that share back on the card, and returning
 * (or voiding the sale of) an unspent card refunds it. The daily expiry job
 * sends no reminder and books no breakage.
 *
 * The save keeps `pausedSince`: set when the switch goes off, cleared when it
 * comes on, and then every card that was still good when it went off lasts
 * the days it was off longer (`extendGiftCardsAfterPause`), so a holder never
 * loses days they could not use.
 */

export const GIFT_CARDS_OFF_MESSAGE = "Gift cards are switched off in Settings → Gift cards";

/** A gift card action refused while gift cards are switched off: 409 `GIFT_CARDS_OFF`. */
export class GiftCardsOffError extends ApiError {
  constructor() {
    super(GIFT_CARDS_OFF_MESSAGE, 409, "GIFT_CARDS_OFF");
    this.name = "GiftCardsOffError";
  }
}

type SettingsLike = { giftCards?: unknown };

/** Whether gift cards are switched on, from the given settings or the request's read. */
export async function giftCardsOn(settings?: SettingsLike): Promise<boolean> {
  return giftCardsSwitchedOn((settings ?? (await getSettingsLean())).giftCards);
}

/** Refuses (`GiftCardsOffError`) while gift cards are switched off. */
export async function assertGiftCardsOn(settings?: SettingsLike): Promise<void> {
  if (!(await giftCardsOn(settings))) throw new GiftCardsOffError();
}

/** What a Settings → Gift cards save does to the switch: turns it off, on, or neither. */
export function giftCardSwitchChange(before: unknown, after: unknown): "off" | "on" | null {
  const was = giftCardsSwitchedOn(before);
  const is = giftCardsSwitchedOn(after);
  if (was === is) return null;
  return is ? "on" : "off";
}

/** When the switch went off, as the settings before an "on" save hold it; null when unknown. */
export function giftCardsPausedSince(before: unknown): Date | null {
  const since = normalizeGiftCardSettings(before).pausedSince;
  return since ? new Date(since) : null;
}

const DAY_MS = 86_400_000;

/** The whole days gift cards were off, a part of a day counted as a whole one. */
export function daysSwitchedOff(pausedSince: Date, now: Date): number {
  const ms = now.getTime() - pausedSince.getTime();
  return ms > 0 ? Math.ceil(ms / DAY_MS) : 0;
}

/** At most this many ids in one update. */
const UPDATE_CHUNK = 500;

/**
 * Switching gift cards on again: each card that was still good when they went
 * off (live, spent or blocked, with an expiry after that moment) lasts as many
 * days longer as they were off, to the end of that business day. Cards that
 * never expire, void cards and cards past their date before the switch went
 * off keep theirs. In the settings save's transaction. No money moves, so no
 * card gets a history row; the save's activity log entry says how many moved.
 */
export async function extendGiftCardsAfterPause(params: {
  pausedSince: Date;
  now: Date;
  timeZone: string;
  tx: Executor;
}): Promise<{ cards: number; days: number }> {
  const { pausedSince, timeZone, tx } = params;
  const days = daysSwitchedOff(pausedSince, params.now);
  if (days === 0) return { cards: 0, days: 0 };
  const rows = await tx
    .select({ _id: giftCards._id, expiresAt: giftCards.expiresAt })
    .from(giftCards)
    .where(and(inArray(giftCards.status, ["active", "redeemed", "blocked"]), isNotNull(giftCards.expiresAt), gt(giftCards.expiresAt, pausedSince)));
  // Cards sold the same day share a last day: one update per new last day.
  const byNewExpiry = new Map<number, string[]>();
  for (const row of rows) {
    const to = dayEnd(addDays(businessDay(row.expiresAt!, timeZone), days), timeZone).getTime();
    byNewExpiry.set(to, [...(byNewExpiry.get(to) ?? []), row._id]);
  }
  for (const [to, ids] of byNewExpiry) {
    for (let start = 0; start < ids.length; start += UPDATE_CHUNK) {
      await tx
        .update(giftCards)
        .set({ expiresAt: new Date(to) })
        .where(inArray(giftCards._id, ids.slice(start, start + UPDATE_CHUNK)));
    }
  }
  return { cards: rows.length, days };
}
