import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { RegisterSessionDetail } from "@/components/sales/register-session-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { registerSessionPageData } from "@/lib/sales/page-data";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One register session: the X report while open, the Z report once closed. A cashier reads only their own drawers (`drawerReaderOf`). */
export default async function RegisterSessionPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "sales.view");
  const data = await registerSessionPageData(session.user, id);
  if (!data) notFound();
  return <RegisterSessionDetail session={data.view} canApprove={hasPermission(session.user.permissions, "pos.approve_variance")} timeZone={data.timezone} />;
}
