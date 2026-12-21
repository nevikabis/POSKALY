import { setRequestLocale } from "next-intl/server";
import { CATERING_PAGE_READERS, cateringCan } from "@/components/catering/catering-route";
import { CateringEventPage } from "@/components/catering/events/event-page";
import { cateringPageSession as requirePermission } from "@/lib/catering/catering-page-session";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/**
 * BT C1 Catering (D-805; §9.5 Web): one event's page: the overview (C1), the money (C2), the cooking (C3) and the
 * logistics (C4) tabs. The module, `catering.events` and a catering key gate it; another branch's event answers 404.
 */
export default async function Route({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, CATERING_PAGE_READERS, "any", { module: "catering" });
  return <CateringEventPage eventId={id} can={cateringCan(session)} />;
}
