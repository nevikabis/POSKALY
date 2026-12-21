import { requireFeature } from "@/lib/port-shims/page-feature";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { ApplicationRecord } from "@/components/installments/application-record";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { isValidId as isRecordId } from "@/lib/ids";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** An installment application (CG3 W3-T2, IN10): read with installments.view; Approve and Decline need installments.approve. */
export default async function InstallmentApplicationRoute({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  const session = await requirePermission(locale, "installments.view");
  if (!isRecordId(id)) notFound();
  const has = (key: string) => hasPermission(session.user.permissions, key);
  return <ApplicationRecord id={id} canApprove={has("installments.approve")} canSell={has("installments.sell")} />;
}
