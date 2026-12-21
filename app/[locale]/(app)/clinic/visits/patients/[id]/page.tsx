import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { PatientRecordPage } from "@/components/clinic/patient-record-page";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** BT T3 Clinic (D-756): a patient's medical record. Needs clinic.view_records. */
export default async function Route({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeature("clinic.records");
  const session = await requirePermission(locale, "clinic.view_records");
  return <PatientRecordPage customerId={id} zone={await businessTimeZone()} />;
}
