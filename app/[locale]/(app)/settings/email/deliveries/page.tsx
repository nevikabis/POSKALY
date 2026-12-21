import { setRequestLocale } from "next-intl/server";
import { DeliveryLogTable } from "@/components/settings/delivery-logs/delivery-log-table";
import { requirePermission } from "@/lib/access/page-guard";
import { parsePageQuery } from "@/lib/api/validate";
import { DeliveryLogQuerySchema, listEmailDeliveries } from "@/lib/notifications/delivery-logs";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Settings → Email → Delivery log. */
export default async function Page({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requirePermission(locale, "settings.email");
  const list = await listEmailDeliveries(parsePageQuery(await searchParams, DeliveryLogQuerySchema));
  return <DeliveryLogTable list={list} />;
}
