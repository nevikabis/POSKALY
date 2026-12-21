import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { KioskBoard } from "@/components/kiosk/kiosk-board";

interface PageProps { params: Promise<{ locale: string }> }

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "kioskScreen" });
  return { title: t("title") };
}

export default async function KioskBoardPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  return <KioskBoard />;
}
