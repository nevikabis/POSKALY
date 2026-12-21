import { setRequestLocale } from "next-intl/server";
import { LaundryRoute, laundryPageSession as requirePermission } from "@/components/laundry/laundry-route";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT L Laundry (D-780): Laundry → the laundry's settings and routes. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "jobs.view");
  return <LaundryRoute session={session} section="settings" />;
}
