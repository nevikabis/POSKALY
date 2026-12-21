import { setRequestLocale } from "next-intl/server";
import { CateringRoute } from "@/components/catering/catering-route";
import { cateringPageSession as requirePermission } from "@/lib/catering/catering-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT C1 Catering (D-805): Catering → Settings → Catering (catering.manage). */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, ["catering.manage"], "any", { module: "catering" });
  return <CateringRoute session={session} section="settings" />;
}
