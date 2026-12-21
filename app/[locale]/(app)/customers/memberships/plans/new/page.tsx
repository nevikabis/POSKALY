import { requireFeaturePage } from "@/lib/business-type/page";
import { setRequestLocale } from "next-intl/server";
import { PlanEditorLoader } from "@/components/memberships/plan-editor-loader";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ kind?: string }>;
}

/** A new package or membership (CG3 W3-T6, SV25): `?kind=package|membership`. Needs memberships.manage. */
export default async function NewPlanRoute({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const { kind } = await searchParams;
  setRequestLocale(locale);
  await requireFeaturePage("memberships");
  await requirePermission(locale, "memberships.manage");
  return <PlanEditorLoader planId={null} kind={kind === "membership" ? "membership" : "package"} canManage />;
}
