import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { LabPage } from "@/components/clinic/lab-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT T3 Clinic (D-756): the lab's work list and the desk's tests to bill. Needs clinic.lab_results or clinic.order_tests. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("clinic.records");
  const session = await requirePermission(locale, ["clinic.lab_results", "clinic.order_tests"]);
  const may = (key: string) => hasPermission(session.user.permissions, key);
  return <LabPage zone={await businessTimeZone()} canResults={may("clinic.lab_results")} canOrder={may("clinic.order_tests")} />;
}
