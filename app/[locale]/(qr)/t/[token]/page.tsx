import type { Metadata } from "next";
import { headers } from "next/headers";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { QrGuestPage, QrGuestUnavailable } from "@/components/restaurant/qr/qr-guest-page";
import { CLIENT_IP_HEADER } from "@/lib/api/client-ip";
import { checkRateLimit, rateLimitPresets } from "@/lib/rate-limit";
import { guestQrPage } from "@/lib/restaurant/qr-page";

interface PageProps {
  params: Promise<{ locale: string; token: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.qr.guest" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * rst-t6 (posmic (qr)/table/[token]): the guest's page of a table's QR code, `/t/{token}`, signed out. Read on the server
 * from the code alone; a code that opens nothing shows the same card whatever the reason. Rate limited by address.
 */
export default async function TableQrPage({ params }: PageProps) {
  const { locale, token } = await params;
  setRequestLocale(locale);
  const address = (await headers()).get(CLIENT_IP_HEADER) || "unknown";
  const limit = await checkRateLimit(`qr:page:${address}`, rateLimitPresets.lenient);
  if (!limit.allowed) return <QrGuestUnavailable reason="busy" />;
  const page = await guestQrPage(token);
  if (!page.valid) return <QrGuestUnavailable reason="invalid" />;
  // Dates cross to the browser as strings.
  return <QrGuestPage token={token} initial={JSON.parse(JSON.stringify(page))} />;
}
