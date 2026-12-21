import { requirePermission } from "@/lib/access/page-guard";
import { GiftCardsSettingsContent } from "./gift-cards-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.gift_cards");
  return <GiftCardsSettingsContent />;
}
