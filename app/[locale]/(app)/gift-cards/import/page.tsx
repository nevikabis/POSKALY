import { setRequestLocale } from "next-intl/server";
import { GiftCardImport } from "@/components/gift-cards/gift-card-import";
import { GiftCardsOff } from "@/components/gift-cards/gift-cards-off";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { giftCardImportPageData } from "@/lib/gift-cards/page-data";
import { giftCardsOn } from "@/lib/gift-cards/gift-card-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Import the gift cards a business already owed before posify, from a CSV (R6, `gift_cards.import`). */
export default async function GiftCardImportPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "gift_cards.import");
  if (!(await giftCardsOn())) return <GiftCardsOff locale={locale} canSwitchOn={hasPermission(session.user.permissions, "settings.gift_cards")} />;
  const { currency } = await giftCardImportPageData();
  return <GiftCardImport currency={currency} />;
}
