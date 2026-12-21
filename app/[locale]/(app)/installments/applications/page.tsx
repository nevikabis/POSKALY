import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { ApplicationsPage } from "@/components/installments/applications-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Installments → Applications (CG3 W3-T2, IN8): read with installments.view; approvers land on "Waiting for approval". */
export default async function InstallmentApplicationsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  const session = await requirePermission(locale, "installments.view");
  const has = (key: string) => hasPermission(session.user.permissions, key);
  return <ApplicationsPage canSell={has("installments.sell")} canApprove={has("installments.approve")} />;
}
