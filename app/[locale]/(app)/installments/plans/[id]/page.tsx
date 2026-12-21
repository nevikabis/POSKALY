import { requireFeature } from "@/lib/port-shims/page-feature";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { PlanEditor } from "@/components/installments/plan-editor";
import { requirePermission } from "@/lib/access/page-guard";
import { isValidId as isRecordId } from "@/lib/ids";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** An installment plan (CG3 W3-T2, IN13), opened at Review: installments.approve. */
export default async function InstallmentPlanRoute({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  await requirePermission(locale, "installments.approve");
  if (!isRecordId(id)) notFound();
  return <PlanEditor id={id} />;
}
