import { requireFeaturePage } from "@/lib/business-type/page";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { PlanEditorLoader } from "@/components/memberships/plan-editor-loader";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { isRecordId } from "@/lib/catalog/page-reads";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One plan (CG3 W3-T6, SV25): read with memberships.view, changed with memberships.manage. */
export default async function PlanRoute({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("memberships");
  const session = await requirePermission(locale, "memberships.view");
  if (!isRecordId(id)) notFound();
  return <PlanEditorLoader planId={id} kind="package" canManage={hasPermission(session.user.permissions, "memberships.manage")} />;
}
