import "server-only";

import { NotFoundError } from "@/lib/api/errors";
import { parsePageQuery } from "@/lib/api/validate";
import { isEmailDeliveryConfigured } from "@/lib/email/email";
import { giftCardDeliveries } from "@/lib/gift-cards/gift-card-delivery";
import { giftCardFilterQuery, GiftCardsPageQuerySchema } from "@/lib/gift-cards/gift-card-export";
import { giftCardListSummary } from "@/lib/gift-cards/gift-card-reports";
import { giftCardDetail, listGiftCards, readGiftCardSettings } from "@/lib/gift-cards/gift-cards";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * What the Gift cards pages (app/[locale]/(app)/gift-cards) read, as plain
 * data: the pages keep only their guard, their 404 and the viewer's rights.
 */

type Search = Record<string, string | string[] | undefined>;

/** Gift cards → Import: the currency the imported balances are in. */
export async function giftCardImportPageData() {
  const { currency } = await readGiftCardSettings();
  return { currency };
}

/**
 * Gift cards: one page of the filtered list, the tiles above it, and, for a
 * viewer who may issue (`canIssue`), the limits the issue form works within.
 */
export async function giftCardsPageData(search: Search, options: { canIssue: boolean }) {
  const query = parsePageQuery(search, GiftCardsPageQuerySchema);
  const now = new Date();
  const filter = await giftCardFilterQuery(query, now);
  const [list, settings, summary] = await Promise.all([
    listGiftCards({ ...filter, page: query.page, limit: query.limit ?? 20 }, now),
    options.canIssue ? readGiftCardSettings() : null,
    giftCardListSummary(now),
  ]);
  return {
    list,
    summary,
    now,
    issueSettings: settings
      ? {
          currency: settings.currency,
          minValue: settings.giftCards.minValue,
          maxValue: settings.giftCards.maxValue,
          defaultExpiryDays: settings.giftCards.defaultExpiryDays,
          pinRequired: settings.giftCards.pinRequired,
          acceptRedemption: settings.giftCards.acceptRedemption,
        }
      : undefined,
  };
}

/** One gift card with the first page of its history and its emails, or null when there is no such card. */
export async function giftCardPageData(id: string) {
  const detail = await giftCardDetail(id).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!detail) return null;
  const [deliveries, settings] = await Promise.all([giftCardDeliveries(id), getSettingsLean()]);
  return {
    card: detail.card,
    transactions: detail.transactions,
    historyCursor: detail.historyCursor,
    deliveries,
    pinLength: (await readGiftCardSettings(settings)).giftCards.pinLength,
    storeName: settings.general?.storeName ?? null,
    emailConfigured: isEmailDeliveryConfigured(settings),
  };
}
