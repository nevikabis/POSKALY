import { setRequestLocale } from "next-intl/server";
import { AccessRoute } from "@/components/gym/access/access-route";
import { requirePermission } from "@/lib/access/page-guard";
import { ACCESS_READ_KEYS } from "@/lib/gym/access-sections";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 2 G2 Gym & Club (D-782): Customers → Gate and attendance → the desk: scan a card or type a member no., the gate's answer, check in and out, override, who is in. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, [...ACCESS_READ_KEYS]);
  return <AccessRoute session={session} section="desk" />;
}
