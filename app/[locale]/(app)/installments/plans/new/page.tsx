import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { PlanEditor } from "@/components/installments/plan-editor";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** New installment plan (CG3 W3-T2, IN13): installments.approve. */
export default async function NewInstallmentPlanRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  await requirePermission(locale, "installments.approve");
  return <PlanEditor />;
}
