import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { VisitsPage } from "@/components/clinic/visits-page";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T3 Clinic (D-756): the visits still to sign. Needs clinic.view_records (the feature `clinic.records`, a clinic's). */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("clinic.records");
  const session = await requirePermission(locale, "clinic.view_records");
  return <VisitsPage zone={await businessTimeZone()} />;
}
