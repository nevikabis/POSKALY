import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { VisitPage } from "@/components/clinic/visit-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** BT T3 Clinic (D-756): one visit's record. Needs clinic.view_records; writing asks the nurse's or the doctor's key. */
export default async function Route({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeature("clinic.records");
  const session = await requirePermission(locale, "clinic.view_records");
  const may = (key: string) => hasPermission(session.user.permissions, key);
  return <VisitPage visitId={id} zone={await businessTimeZone()} canVitals={may("clinic.record_vitals")} canNotes={may("clinic.write_notes")} canOrder={may("clinic.order_tests")} canBill={may("appointments.book") && may("pos.access")} />;
}
