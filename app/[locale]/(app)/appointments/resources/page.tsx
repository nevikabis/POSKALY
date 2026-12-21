import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { businessTimeZone } from "@/lib/hr/hr-time-server";
import { ResourcesPage } from "@/components/appointments/resources-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** CG3 W3-T4 (SV2): resources. Needs appointments.settings. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("appointments.booking");
  const session = await requirePermission(locale, "appointments.settings");
  const zone = await businessTimeZone();
  const canBook = hasPermission(session.user.permissions, "appointments.book");
  const canManage = hasPermission(session.user.permissions, "appointments.manage");
  return <ResourcesPage zone={zone} />;
}
