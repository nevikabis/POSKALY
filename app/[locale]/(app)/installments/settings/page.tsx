import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { InstallmentSettingsPage } from "@/components/installments/settings-page";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Installments → Settings (CG3 W3-T2, IN14): installments.approve (the nearest rule). */
export default async function InstallmentSettingsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  await requirePermission(locale, "installments.approve");
  return <InstallmentSettingsPage />;
}
