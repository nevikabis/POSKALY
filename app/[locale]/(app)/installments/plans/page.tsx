import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { PlansPage } from "@/components/installments/plans-page";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Installments → Plans (CG3 W3-T2, IN12): installments.approve (the nearest rule: plans have no permission of their own). */
export default async function InstallmentPlansRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  await requirePermission(locale, "installments.approve");
  return <PlansPage />;
}
