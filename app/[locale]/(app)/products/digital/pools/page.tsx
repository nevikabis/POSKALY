import { setRequestLocale } from "next-intl/server";
import { PoolsPage } from "@/components/digital/pools-page";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Products -> Digital goods -> Code pools (CG3 W3-T7, DG3): the sealed stocks of codes. Needs digital.manage. */
export default async function PoolsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("digital");
  const session = await requirePermission(locale, "digital.manage");
  return <PoolsPage canManage={hasPermission(session.user.permissions, "digital.manage")} />;
}
