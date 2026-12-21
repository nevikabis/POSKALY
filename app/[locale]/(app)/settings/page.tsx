import { redirect } from "next/navigation";
import { requirePermission } from "@/lib/access/page-guard";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** The bare /settings opens General. */
export default async function SettingsIndex({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.*");
  redirect(await localeHref(locale, "/settings/general"));
}
