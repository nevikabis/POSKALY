import { setRequestLocale } from "next-intl/server";
import { GiftCardsContent } from "@/components/gift-cards/gift-cards-content";
import { GiftCardsOff } from "@/components/gift-cards/gift-cards-off";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { giftCardsPageData } from "@/lib/gift-cards/page-data";
import { giftCardsOn } from "@/lib/gift-cards/gift-card-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Gift cards: every card sold at the till, issued from the back office or
 * imported, by status and the day it was issued (`gift_cards.manage`), under
 * tiles for what the cards hold and what moved this month (R9); the CSV is
 * the same filter's. Issuing and importing (R6) are `gift_cards.issue` and
 * `gift_cards.import`.
 */
export default async function GiftCardsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "gift_cards.manage");
  const permissions = session.user.permissions;
  // Switched off in Settings → Gift cards (2026-10-27): the menu hides the page; a link to it says why.
  if (!(await giftCardsOn())) return <GiftCardsOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.gift_cards")} />;
  const can = { issue: hasPermission(permissions, "gift_cards.issue"), import: hasPermission(permissions, "gift_cards.import") };
  const { list, summary, now, issueSettings } = await giftCardsPageData(await searchParams, { canIssue: can.issue });
  return (
    <GiftCardsContent
      data={list.rows}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: Math.max(1, Math.ceil(list.total / list.limit)) }}
      summary={summary}
      now={now.toISOString()}
      can={can}
      issueSettings={issueSettings}
    />
  );
}
