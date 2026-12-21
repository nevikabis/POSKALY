import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { KitchenScreen } from "@/components/restaurant/kitchen-display/kitchen-screen";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.kitchen.screen" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * RST13 (RG-11, D-371): a kitchen screen paired to one branch, outside the app's shell and with no member session (its own
 * route group, as the kiosk has). It reads nothing on the server: the screen's cookie is the server's, and every call the
 * screen makes carries it. The kitchen routes hold it to its branch's kitchen and refuse it while the restaurant is off.
 */
export default async function KitchenScreenPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <KitchenScreen />;
}
