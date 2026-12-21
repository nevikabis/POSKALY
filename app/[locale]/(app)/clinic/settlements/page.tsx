import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { SettlementsPage } from "@/components/clinic/settlements-page";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T3 Clinic (D-756): the doctors' months. Needs clinic.settlements. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("clinic.records");
  const session = await requirePermission(locale, "clinic.settlements");
  return <SettlementsPage zone={await businessTimeZone()} />;
}
