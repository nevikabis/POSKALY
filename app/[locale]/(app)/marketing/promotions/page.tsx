import { setRequestLocale } from "next-intl/server";
import { PromotionsOff } from "@/components/marketing/marketing-page-shell";
import { PromotionsContent } from "@/components/marketing/promotions/promotions-content";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { listCustomerGroups } from "@/lib/customers/customer-groups";
import { promotionsSwitchedOn } from "@/lib/marketing/promotion-switch";
import { promotionFormOptions } from "@/lib/marketing/promotions/promotion-choices";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ search?: string }>;
}

/**
 * Marketing → Promotions (docs/CRM_PLAN.md P38–P42): the automatic offers,
 * and making and changing them (`marketing.promotions`). Switched off in
 * Settings → Marketing, the menu hides it and a link to it says why. What an
 * offer may name comes from here: the tiers, groups, categories, brands and
 * branches the business has.
 */
export default async function MarketingPromotionsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "marketing.promotions");
  const settings = await getSettingsLean();
  if (!(await promotionsSwitchedOn(settings))) {
    return <PromotionsOff locale={locale} canSwitchOn={hasPermission(session.user.permissions, "marketing.manage")} />;
  }
  const { search } = await searchParams;
  const [groups, choices] = await Promise.all([listCustomerGroups(), promotionFormOptions()]);
  const loyalty = normalizeLoyaltySettings((settings as { loyalty?: unknown }).loyalty);
  return (
    <PromotionsContent
      initialSearch={typeof search === "string" ? search.slice(0, 60) : ""}
      options={{
        loyaltyEnabled: loyalty.enabled,
        tiers: [...loyalty.tiers].sort((a, b) => a.threshold - b.threshold).map((tier) => tier.name),
        groups: groups.map((group) => ({ id: group.id, name: group.name })),
        ...choices,
      }}
    />
  );
}
