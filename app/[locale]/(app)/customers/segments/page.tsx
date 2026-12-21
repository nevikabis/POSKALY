import { setRequestLocale } from "next-intl/server";
import { SegmentsContent } from "@/components/marketing/segments/segments-content";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { customerFormOptions } from "@/lib/customers/customer-groups";
import { listCustomerTags } from "@/lib/customers/customers";
import { segmentViewerOf } from "@/lib/marketing/segments";
import { locales } from "@/config/i18n.config";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Customers → Segments (docs/CRM_PLAN.md §4.7): lists of customers by rules,
 * each with who it matches today. Seeing them is marketing.view, changing
 * them marketing.manage. What the builder offers comes from here: the tiers,
 * groups, tags, branches and languages the business has.
 */
export default async function CustomerSegmentsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "marketing.view");
  const user = session.user;
  const viewer = segmentViewerOf(user);
  const [options, tags, settings] = await Promise.all([customerFormOptions(scopeOf(user)), listCustomerTags(), getSettingsLean()]);
  const loyalty = normalizeLoyaltySettings((settings as { loyalty?: unknown }).loyalty);
  const supported = (settings as { general?: { supportedLanguages?: string[] | null } | null }).general?.supportedLanguages;
  const languages = locales.filter((code) => !supported?.length || supported.includes(code));
  return (
    <SegmentsContent
      canManage={hasPermission(user.permissions, "marketing.manage")}
      viewer={{ limited: viewer.locationIds !== null, sales: viewer.sales, dues: viewer.dues }}
      options={{
        loyaltyEnabled: loyalty.enabled,
        tiers: [...loyalty.tiers].sort((a, b) => a.threshold - b.threshold).map((tier) => tier.name),
        groups: options.groups.map((group) => ({ id: group.id, name: group.name })),
        tags,
        branches: options.branches.map((branch) => ({ id: branch.id, name: branch.name })),
        // A branch someone limited to some may name in "bought at" (P20).
        myBranchIds: viewer.locationIds === null ? null : options.myBranchIds,
        languages,
      }}
    />
  );
}
