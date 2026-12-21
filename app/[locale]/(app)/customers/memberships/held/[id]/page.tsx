import { requireFeaturePage } from "@/lib/business-type/page";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { HoldingDetailView } from "@/components/memberships/holding-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { isRecordId } from "@/lib/catalog/page-reads";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** A customer's package or membership (CG3 W3-T6, SV26): read with memberships.view, changed with memberships.manage. */
export default async function HoldingRoute({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("memberships");
  const session = await requirePermission(locale, "memberships.view");
  if (!isRecordId(id)) notFound();
  return <HoldingDetailView id={id} canManage={hasPermission(session.user.permissions, "memberships.manage")} />;
}
