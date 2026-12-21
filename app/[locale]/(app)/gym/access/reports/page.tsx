import { setRequestLocale } from "next-intl/server";
import { AccessRoute } from "@/components/gym/access/access-route";
import { requirePermission } from "@/lib/access/page-guard";
import { ACCESS_READ_KEYS } from "@/lib/gym/access-sections";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 2 G2 Gym & Club (D-782): Customers → Gate and attendance → attendance, peak hours, absent members, class fill, facilities and lockers, equipment, guests, events. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, [...ACCESS_READ_KEYS]);
  return <AccessRoute session={session} section="reports" />;
}
