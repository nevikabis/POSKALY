import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { CampaignResultsContent } from "@/components/marketing/campaigns/campaign-results-content";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { NotFoundError } from "@/lib/api/errors";
import { campaignRecipientPage, campaignResults } from "@/lib/marketing/campaign-results";
import { segmentViewerOf } from "@/lib/marketing/segments";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/**
 * Marketing → Campaigns → one campaign's results (docs/CRM_PLAN.md §4.6,
 * P23): counts by channel and state, skip reasons, SMS parts, who came back
 * and the recipient list. marketing.view; "came back" also needs sales.view;
 * pause, resume and cancel need marketing.send.
 */
export default async function CampaignResultsPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "marketing.view");
  const loaded = await Promise.all([campaignResults(id, segmentViewerOf(session.user)), campaignRecipientPage(id)]).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  const [results, recipients] = loaded;
  return <CampaignResultsContent initial={results} initialRecipients={recipients} canSend={hasPermission(session.user.permissions, "marketing.send")} />;
}
