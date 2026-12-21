import { requireFeaturePage } from "@/lib/business-type/page";
import { setRequestLocale } from "next-intl/server";
import { MembershipsPage } from "@/components/memberships/memberships-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Customers → Memberships and packages (CG3 W3-T6, SV24): read with memberships.view, changed with memberships.manage. */
export default async function MembershipsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("memberships");
  const session = await requirePermission(locale, "memberships.view");
  return <MembershipsPage canManage={hasPermission(session.user.permissions, "memberships.manage")} />;
}
