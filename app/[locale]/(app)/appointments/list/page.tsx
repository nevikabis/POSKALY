import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { hasFeature } from "@/lib/business-type";
import { AppointmentsListPage } from "@/components/appointments/appointments-list-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** CG3 W3-T4 (SV8): the appointments list. Needs appointments.view. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("appointments.booking");
  const session = await requirePermission(locale, "appointments.view");
  const zone = await businessTimeZone();
  const canBook = hasPermission(session.user.permissions, "appointments.book");
  const canManage = hasPermission(session.user.permissions, "appointments.manage");
  // BT T3 Clinic (D-756): the drawer's "Visit record".
  const canRecord = (await hasFeature("clinic.records")) && hasPermission(session.user.permissions, ["clinic.record_vitals", "clinic.write_notes"]);
  // CLN-A (D-941): the drawer reads the customer's packages only with a package key.
  const canPackages = hasPermission(session.user.permissions, ["memberships.view", "memberships.sell"]);
  return <AppointmentsListPage zone={zone} canBook={canBook} canManage={canManage} canRecord={canRecord} canPackages={canPackages} />;
}
