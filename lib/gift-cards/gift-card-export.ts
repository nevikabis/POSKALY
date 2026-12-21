import "server-only";

import * as z from "zod";
import { desc, inArray, isNotNull, and } from "drizzle-orm";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { csvLine } from "@/lib/catalog/csv";
import { dayEnd, dayStart } from "@/lib/dates/business-time";
import { GIFT_CARD_EXPORT_HEADERS, giftCardExportRow, type GiftCardExportDoc } from "@/lib/gift-cards/gift-card-export-row";
import { giftCardListFilter, readGiftCardSettings, type GiftCardListQuery } from "@/lib/gift-cards/gift-cards";
import { toCardRecord, type GiftCardRecord } from "@/lib/gift-cards/gift-card-store";
import { getDb } from "@/lib/pg/client";
import { customers, giftCards } from "@/lib/pg/schema";

/**
 * The /gift-cards list's URL and its CSV (R9). The file holds the cards the
 * list's tab, search and issued-date filter select — every page, not only
 * the one on screen — by number and last four. NEVER a code or a PIN: the
 * query names the columns it reads, and `code`/`pin_hash` are not among them.
 */

export const GiftCardsFilterSchema = z.object({
  status: z.enum(["all", "active", "redeemed", "void", "expired", "blocked"]).optional(),
  search: z.string().max(200).optional(),
  /** The period picker's value (lib/dates/date-filter.ts), read as the day the card was issued. */
  date: z.string().max(40).optional(),
});

export const GiftCardsPageQuerySchema = GiftCardsFilterSchema.extend({
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * The list query a URL stands for: "all" reads as no tab, the search is cut
 * to what a card number or a last four can be, and the date filter becomes
 * the instants from the first moment of its first business day to the start
 * of the day after its last.
 */
export async function giftCardFilterQuery(query: z.infer<typeof GiftCardsFilterSchema>, now = new Date()): Promise<Omit<GiftCardListQuery, "page" | "limit">> {
  const { timeZone } = await readGiftCardSettings();
  const days = businessDaysOf(query.date, now, timeZone);
  return {
    status: query.status === "all" ? undefined : query.status,
    search: query.search?.trim().slice(0, 60) || undefined,
    ...(days ? { issuedFrom: dayStart(days.from, timeZone), issuedBefore: new Date(dayEnd(days.to, timeZone).getTime() + 1) } : {}),
  };
}

export const GIFT_CARD_EXPORT_MAX_ROWS = 100_000;

/** The columns the file reads: never `code` or `pin_hash`. */
const EXPORT_COLUMNS = {
  number: giftCards.number,
  last4: giftCards.last4,
  status: giftCards.status,
  currency: giftCards.currency,
  initialValue: giftCards.initialValue,
  balance: giftCards.balance,
  customerId: giftCards.customerId,
  source: giftCards.source,
  issuedAt: giftCards.issuedAt,
  expiresAt: giftCards.expiresAt,
} as const;

type ExportCard = GiftCardExportDoc & Pick<GiftCardRecord, "customerId">;

export async function buildGiftCardExport(
  query: Omit<GiftCardListQuery, "page" | "limit">,
  now = new Date(),
): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  const lines = [csvLine(GIFT_CARD_EXPORT_HEADERS)];
  const filter = giftCardListFilter(query, now);
  const [{ timeZone }, customerIds] = await Promise.all([
    readGiftCardSettings(),
    getDb()
      .selectDistinct({ customerId: giftCards.customerId })
      .from(giftCards)
      .where(and(filter, isNotNull(giftCards.customerId))),
  ]);
  const ids = customerIds.map((row) => row.customerId).filter((id): id is string => Boolean(id));
  const buyers = ids.length ? await getDb().select({ _id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, ids)) : [];
  const names = new Map(buyers.map((customer) => [String(customer._id), customer.name]));
  // Newest first, one row past the cap to know the file was cut.
  const cards = (
    await getDb()
      .select(EXPORT_COLUMNS)
      .from(giftCards)
      .where(filter)
      .orderBy(desc(giftCards.issuedAt), desc(giftCards._id))
      .limit(GIFT_CARD_EXPORT_MAX_ROWS + 1)
  ).map((row) => toCardRecord(row) as unknown as ExportCard);
  let count = 0;
  let truncated = false;
  for (const card of cards) {
    if (count === GIFT_CARD_EXPORT_MAX_ROWS) {
      truncated = true;
      break;
    }
    lines.push(csvLine(giftCardExportRow(card, card.customerId ? (names.get(String(card.customerId)) ?? null) : null, timeZone, now)));
    count += 1;
  }
  return { lines, count, truncated };
}
