import { desc } from "drizzle-orm";
import { setRequestLocale } from "next-intl/server";
import { CouponsContent } from "@/components/marketing/coupons/coupons-content";
import { CouponsOff } from "@/components/marketing/marketing-page-shell";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { listCustomerGroups } from "@/lib/customers/customer-groups";
import { couponsSwitchedOn } from "@/lib/marketing/coupon-switch";
import { getDb } from "@/lib/pg/client";
import { customerSegments } from "@/lib/pg/schema";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ search?: string }>;
}

/**
 * Marketing → Coupons (docs/CRM_PLAN.md §4.10): the coupons, and making and
 * changing them (`marketing.coupons`). Switched off in Settings → Marketing,
 * the menu hides it and a link to it says why. Who a coupon may be for comes
 * from here: the tiers, groups and segments the business has.
 */
export default async function MarketingCouponsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "marketing.coupons");
  const settings = await getSettingsLean();
  if (!(await couponsSwitchedOn(settings))) {
    return <CouponsOff locale={locale} canSwitchOn={hasPermission(session.user.permissions, "marketing.manage")} />;
  }
  const { search } = await searchParams;
  const [groups, segments] = await Promise.all([
    listCustomerGroups(),
    getDb().select({ id: customerSegments._id, name: customerSegments.name }).from(customerSegments).orderBy(desc(customerSegments.createdAt)).limit(200),
  ]);
  const loyalty = normalizeLoyaltySettings((settings as { loyalty?: unknown }).loyalty);
  return (
    <CouponsContent
      initialSearch={typeof search === "string" ? search.slice(0, 60) : ""}
      options={{
        loyaltyEnabled: loyalty.enabled,
        tiers: [...loyalty.tiers].sort((a, b) => a.threshold - b.threshold).map((tier) => tier.name),
        groups: groups.map((group) => ({ id: group.id, name: group.name })),
        segments,
      }}
    />
  );
}
