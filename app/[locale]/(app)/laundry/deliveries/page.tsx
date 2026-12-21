import { setRequestLocale } from "next-intl/server";
import { LaundryRoute, laundryPageSession as requirePermission } from "@/components/laundry/laundry-route";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT L2 Laundry (D-783): Laundry → pickups and drop-offs, the riders and a rider's run list. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "jobs.view");
  return <LaundryRoute session={session} section="deliveries" />;
}
