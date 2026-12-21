import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { MyDeliveries } from "@/components/restaurant/deliveries/my-deliveries";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.myDeliveries" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/** rst-t4 (posmic CG-35, D-469): My deliveries, a rider's own page (`restaurant.deliver`), made for a phone. */
export default async function MyDeliveriesPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requirePermission(locale, "restaurant.deliver");
  return <MyDeliveries />;
}
