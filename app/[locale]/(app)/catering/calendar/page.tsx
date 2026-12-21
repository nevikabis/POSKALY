import { setRequestLocale } from "next-intl/server";
import { CATERING_PAGE_READERS, CateringRoute } from "@/components/catering/catering-route";
import { cateringPageSession as requirePermission } from "@/lib/catering/catering-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT C1 Catering (D-805): Catering → the calendar: a month of sessions by day, each day's guests against the kitchen's capacity. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, CATERING_PAGE_READERS, "any", { module: "catering" });
  return <CateringRoute session={session} section="calendar" />;
}
