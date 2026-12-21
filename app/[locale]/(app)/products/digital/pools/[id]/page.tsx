import { setRequestLocale } from "next-intl/server";
import { PoolDetail } from "@/components/digital/pool-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { requireFeaturePage } from "@/lib/business-type/page";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** Products -> Digital goods -> a code pool (CG3 W3-T7, DG3 and DG4): its codes (masked), imports and history. Needs digital.manage. */
export default async function PoolRoute({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("digital");
  const session = await requirePermission(locale, "digital.manage");
  return <PoolDetail poolId={id} canManage={hasPermission(session.user.permissions, "digital.manage")} />;
}
