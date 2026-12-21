import { redirect } from "next/navigation";
import { localeHref } from "@/lib/i18n/locale-routing";
import { CATERING_PAGE_READERS } from "@/components/catering/catering-route";
import { cateringPageSession as requirePermission } from "@/lib/catering/catering-page-session";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT C1 Catering (D-805): the bare /catering opens the calendar; the module and `catering.events` gate it as the tabs. */
export default async function CateringIndex({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, CATERING_PAGE_READERS, "any", { module: "catering" });
  redirect(await localeHref(locale, "/catering/calendar"));
}
