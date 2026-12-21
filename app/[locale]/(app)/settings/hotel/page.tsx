import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Posmic D-846: Settings → Hotel opens the hotel's own rules, Hotel → Settings (check-in and check-out, holds, billing,
 * night audit), which stay on the hotel's page. Whoever sets the hotel up (`hotel.setup`); that page asks the hotel type again.
 */
export default async function HotelSettingsEntry({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "hotel.setup");
  redirect(await localeHref(locale, "/hotel/settings"));
}
