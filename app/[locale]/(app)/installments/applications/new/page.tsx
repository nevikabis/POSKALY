import { requireFeature } from "@/lib/port-shims/page-feature";
import { Suspense } from "react";
import { setRequestLocale } from "next-intl/server";
import { ApplicationWizard } from "@/components/installments/application-wizard";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** New installment application (CG3 W3-T2, IN9): installments.sell; `?id=` reopens a draft at its step. */
export default async function NewInstallmentApplicationRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  const session = await requirePermission(locale, "installments.sell");
  return (
    <Suspense>
      <ApplicationWizard canApprove={hasPermission(session.user.permissions, "installments.approve")} />
    </Suspense>
  );
}
