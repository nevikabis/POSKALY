import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { CustomerDisplay } from "@/components/pos/customer-display";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ register?: string | string[] }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "pos.customerDisplay" });
  return { title: t("title") };
}

/**
 * The customer display (`pos.access`): the window the till opens for the
 * screen facing the customer, outside the app's shell — no sidebar, no
 * header. It reads nothing from the server; the till's window, in the same
 * browser, sends it the sale (lib/pos/customer-display.ts).
 */
export default async function CustomerDisplayPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requirePermission(locale, "pos.access");
  const { register } = await searchParams;
  const registerId = typeof register === "string" && register.trim() ? register.trim() : null;
  return <CustomerDisplay registerId={registerId} />;
}
