import { setRequestLocale } from "next-intl/server";
import { ReviewPage } from "@/components/digital/review-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasFeature } from "@/lib/business-type";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Products -> Digital goods -> Review (BT T2 Digital Goods, D-772): the review rule (a digital goods shop's, `digital.review`;
 * changed with digital.manage) and the orders held by it (digital.approve). Open to either key; each part checks its own.
 */
export default async function DigitalReviewRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("digital");
  const session = await requirePermission(locale, ["digital.manage", "digital.approve"], "any");
  const permissions = session.user.permissions;
  return <ReviewPage canManage={hasPermission(permissions, "digital.manage")} canApprove={hasPermission(permissions, "digital.approve")} ruleOn={(await hasFeature("digital.review"))} />;
}
