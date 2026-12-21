import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { EventSheetPrint } from "@/components/catering/reports/event-sheet-print";
import { cateringPageSession as requirePermission } from "@/lib/catering/catering-page-session";
import { isRecordId } from "@/lib/catalog/page-reads";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** BT Catering C4 (D-808): the event sheet (BEO) of an event, printed by anyone who reads the event (the opt-in `catering` module). */
export default async function CateringEventSheetRoute({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requirePermission(locale, ["catering.view", "catering.manage", "catering.logistics", "catering.payments"], "any", { module: "catering", feature: "catering.events" });
  if (!isRecordId(id)) notFound();
  return <EventSheetPrint eventId={id} />;
}
