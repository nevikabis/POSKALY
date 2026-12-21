import { setRequestLocale } from "next-intl/server";
import { FulfilmentLogPage } from "@/components/digital/fulfilment-log-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Products -> Digital goods -> Fulfilment (CG3 W3-T7, DG5): every delivery and its tries. Reads with digital.manage; Resend needs digital.fulfil. */
export default async function FulfilmentLogRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("digital");
  const session = await requirePermission(locale, "digital.manage");
  return <FulfilmentLogPage canResend={hasPermission(session.user.permissions, "digital.fulfil")} />;
}
