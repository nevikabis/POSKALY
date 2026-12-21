import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** The bare /accounting opens the journals. */
export default async function AccountingIndex({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "accounting.view");
  redirect(await localeHref(locale, "/accounting/journals"));
}
