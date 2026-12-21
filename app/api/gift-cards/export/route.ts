import { withApi } from "@/lib/api/handler";
import { validateQuery } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, datedCsvFilename } from "@/lib/catalog/csv";
import { buildGiftCardExport, giftCardFilterQuery, GiftCardsFilterSchema } from "@/lib/gift-cards/gift-card-export";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

/**
 * GET /api/gift-cards/export?status=&search=&date= — the /gift-cards list's
 * file for its tab, search and issued-date filter (R9, `gift_cards.manage`):
 * number, last four, status, value, balance, buyer, issued, expires. NEVER a
 * code or a PIN. Audited: the row is the only trace a copy was taken; it
 * says whether a search narrowed the file, never what was typed (a whole
 * code pasted into the address bar would otherwise land in the log).
 */
export const GET = withApi(
  { auth: "user", permission: "gift_cards.manage", rateLimit: { action: "gift-cards:export", preset: "lenient" } },
  async ({ request, session }) => {
    await assertGiftCardsOn();
    const query = validateQuery(request, GiftCardsFilterSchema);
    const { lines, count, truncated } = await buildGiftCardExport(await giftCardFilterQuery(query));
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "giftCard",
      changes: { summary: `Exported ${count} gift cards${truncated ? " (the first 100,000)" : ""}` },
      metadata: { status: query.status ?? "all", date: query.date, searched: Boolean(query.search?.trim()) },
    });
    return csvFileResponse(datedCsvFilename("gift-cards"), lines);
  },
);
