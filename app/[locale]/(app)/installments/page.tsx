import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { ContractsPage } from "@/components/installments/contracts-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Installments → Contracts (CG3 W3-T2, IN1): read with installments.view; New application needs installments.sell, the row actions installments.collect. */
export default async function InstallmentsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  const session = await requirePermission(locale, "installments.view");
  const has = (key: string) => hasPermission(session.user.permissions, key);
  return <ContractsPage canSell={has("installments.sell")} canCollect={has("installments.collect")} />;
}
