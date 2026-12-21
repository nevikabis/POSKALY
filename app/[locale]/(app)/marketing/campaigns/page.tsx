import { setRequestLocale } from "next-intl/server";
import { CampaignsContent } from "@/components/marketing/campaigns/campaigns-content";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { automationChoices, listAutomations } from "@/lib/marketing/automations";
import { listCampaignSummaries } from "@/lib/marketing/campaign-results";
import { CAMPAIGN_STATUSES, type CampaignStatus } from "@/lib/marketing/marketing-values";
import { normalizeLoyaltySettings } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ status?: string; page?: string; limit?: string; tab?: string }>;
}

/**
 * Marketing → Campaigns (docs/CRM_PLAN.md §4.6): the one-off campaigns,
 * newest first, by state (`?status=`), and the automatic messages' tab
 * (`?tab=automatic`, §4.8). Seeing them is marketing.view; "New campaign" is
 * marketing.send's; changing an automatic message is marketing.manage's.
 */
export default async function MarketingCampaignsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "marketing.view");
  const query = await searchParams;
  const status = (CAMPAIGN_STATUSES as readonly string[]).includes(query.status ?? "") ? (query.status as CampaignStatus) : undefined;
  const [list, automations, choices, settings] = await Promise.all([
    listCampaignSummaries({
      kind: "one_off",
      status,
      page: Number(query.page) || 1,
      pageSize: Number(query.limit) || 25,
    }),
    listAutomations(),
    automationChoices(),
    getSettingsLean(),
  ]);
  return (
    <CampaignsContent
      list={list}
      canSend={hasPermission(session.user.permissions, "marketing.send")}
      automatic={{
        automations,
        choices,
        canManage: hasPermission(session.user.permissions, "marketing.manage"),
        loyaltyOn: normalizeLoyaltySettings((settings as { loyalty?: unknown }).loyalty).enabled,
      }}
      initialTab={query.tab === "automatic" ? "automatic" : "one_off"}
    />
  );
}
