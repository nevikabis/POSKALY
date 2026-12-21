import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { GiftCardDeliveryCard } from "@/components/gift-cards/gift-card-delivery-card";
import { GiftCardDetail } from "@/components/gift-cards/gift-card-detail";
import { GiftCardsOff } from "@/components/gift-cards/gift-cards-off";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { giftCardPageData } from "@/lib/gift-cards/page-data";
import { giftCardsOn } from "@/lib/gift-cards/gift-card-switch";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One gift card: what it holds, where it was sold, every movement, and its emails (`gift_cards.manage`; R10). */
export default async function GiftCardPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "gift_cards.manage");
  const permissions = session.user.permissions;
  if (!(await giftCardsOn())) return <GiftCardsOff locale={locale} canSwitchOn={hasPermission(permissions, "settings.gift_cards")} />;
  const data = await giftCardPageData(id);
  if (!data) notFound();
  return (
    <div className="space-y-6">
      <GiftCardDetail
        card={data.card}
        transactions={data.transactions}
        historyCursor={data.historyCursor}
        pinLength={data.pinLength}
        storeName={data.storeName}
        can={{
          manage: hasPermission(permissions, "gift_cards.manage"),
          void: hasPermission(permissions, "gift_cards.void"),
          block: hasPermission(permissions, "gift_cards.block"),
          reveal: hasPermission(permissions, "gift_cards.reveal"),
          viewSales: hasPermission(permissions, "sales.view"),
          viewCustomers: hasPermission(permissions, "customers.view"),
        }}
      />
      {/* R10: the card's emails, and sending its code again. */}
      <GiftCardDeliveryCard
        card={data.card}
        deliveries={data.deliveries}
        canResend={hasPermission(permissions, "gift_cards.reveal")}
        emailConfigured={data.emailConfigured}
      />
    </div>
  );
}
