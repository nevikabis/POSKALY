import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { ReportsPage } from "@/components/appointments/reports-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** CG3 W3-T4 (SV13): appointment reports. Needs appointments.manage. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("appointments.booking");
  const session = await requirePermission(locale, "appointments.manage");
  const zone = await businessTimeZone();
  const canBook = hasPermission(session.user.permissions, "appointments.book");
  const canManage = hasPermission(session.user.permissions, "appointments.manage");
  return <ReportsPage zone={zone} />;
}
