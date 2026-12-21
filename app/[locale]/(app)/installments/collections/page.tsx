import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { CollectionsPage } from "@/components/installments/collections-page";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Installments → Collections (CG3 W3-T2, IN11): installments.collect. */
export default async function InstallmentCollectionsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("installments");
  await requirePermission(locale, "installments.collect");
  return <CollectionsPage />;
}
