import { setRequestLocale } from "next-intl/server";
import { CampaignWizard, type WizardFilterOptions } from "@/components/marketing/campaigns/campaign-wizard";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { customerFormOptions } from "@/lib/customers/customer-groups";
import { listCustomerTags } from "@/lib/customers/customers";
import { campaignWizardOptions, wizardChipCounts } from "@/lib/marketing/campaign-wizard";
import { segmentViewerOf } from "@/lib/marketing/segments";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ customers?: string | string[]; segmentId?: string | string[] }>;
}

/**
 * Marketing → Campaigns → New campaign (docs/CRM_PLAN.md §4.6): the five
 * steps, who, how, what, the count and when. marketing.send. `?customers=`
 * (ids, comma separated) comes from the customer list's "Send message" with
 * those customers picked; `?segmentId=` starts from a saved segment.
 */
export default async function NewCampaignPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "marketing.send");
  const user = session.user;
  const query = await searchParams;
  const pickedIds = (Array.isArray(query.customers) ? query.customers.join(",") : (query.customers ?? "")).split(",").filter(Boolean);
  const segmentId = typeof query.segmentId === "string" && /^[0-9a-f]{24}$/i.test(query.segmentId) ? query.segmentId.toLowerCase() : null;
  const viewer = segmentViewerOf(user);
  const [options, formOptions, tags, settings] = await Promise.all([
    campaignWizardOptions({ userId: user.id, viewer, pickedIds }),
    customerFormOptions(scopeOf(user)),
    listCustomerTags(),
    getSettingsLean(),
  ]);
  const loyalty = normalizeLoyaltySettings((settings as { loyalty?: unknown }).loyalty);
  const filters: Omit<WizardFilterOptions, "counts"> = {
    loyaltyEnabled: loyalty.enabled,
    tiers: [...loyalty.tiers].sort((a, b) => a.threshold - b.threshold).map((tier) => tier.name),
    groups: formOptions.groups.map((group) => ({ id: group.id, name: group.name })),
    tags,
    // "Bought at" reads sales; someone who may not read them filters by where a customer was added (P11, P20).
    branches: (viewer.sales && viewer.locationIds !== null
      ? formOptions.branches.filter((branch) => formOptions.myBranchIds.includes(branch.id))
      : formOptions.branches
    ).map((branch) => ({ id: branch.id, name: branch.name })),
    branchRule: viewer.sales ? "boughtAt" : "createdAt",
  };
  // The number beside each chip, for the chips the wizard shows (docs/CRM_PLAN.md §14 U10).
  const counts = await wizardChipCounts({
    viewer,
    tiers: filters.loyaltyEnabled ? filters.tiers : [],
    groupIds: filters.groups.map((group) => group.id),
    tags: filters.tags,
    branchIds: filters.branches.length > 1 ? filters.branches.map((branch) => branch.id) : [],
    branchRule: filters.branchRule,
  });
  return (
    <CampaignWizard
      options={options}
      filters={{ ...filters, counts }}
      initialSegmentId={segmentId && options.segments.some((segment) => segment.id === segmentId) ? segmentId : null}
      canManageTemplates={hasPermission(user.permissions, "marketing.manage")}
    />
  );
}
