import { setRequestLocale } from "next-intl/server";
import { DeliveryLogTable } from "@/components/settings/delivery-logs/delivery-log-table";
import { requirePermission } from "@/lib/access/page-guard";
import { parsePageQuery } from "@/lib/api/validate";
import { DeliveryLogQuerySchema, listSmsDeliveries } from "@/lib/notifications/delivery-logs";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Settings → SMS → Delivery log. */
export default async function Page({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requirePermission(locale, "settings.sms");
  const list = await listSmsDeliveries(parsePageQuery(await searchParams, DeliveryLogQuerySchema));
  return <DeliveryLogTable list={list} />;
}
