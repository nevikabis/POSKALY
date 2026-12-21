import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * The bare /customers/memberships/plans (its folder holds only `new` and `[id]`) answered 404. It opens Customers →
 * Memberships and packages, whose first view is the plans.
 */
export default async function MembershipPlansIndex({ params }: PageProps) {
  const { locale } = await params;
  await requireFeaturePage("memberships");
  await requirePermission(locale, "memberships.view");
  redirect(await localeHref(locale, "/customers/memberships"));
}
