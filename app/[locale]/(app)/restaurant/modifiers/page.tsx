import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { ModifierGroupsContent } from "@/components/restaurant/modifier-groups-content";
import { requirePermission } from "@/lib/access/page-guard";
import { readModifiersPage } from "@/lib/restaurant/restaurant-reads";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.modifiers" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/** RST5 (D-330): Restaurant → Modifiers, the business's modifier groups (`restaurant.manage`). */
export default async function ModifierGroupsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requirePermission(locale, "restaurant.manage");
  const { groups, categories } = await readModifiersPage();
  return <ModifierGroupsContent initial={groups} categories={categories} />;
}
