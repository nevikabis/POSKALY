import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { locales, type Locale } from "@/config/i18n.config";
import { KioskTerminal } from "@/components/kiosk/kiosk-terminal";
import { resolveLocaleRouting } from "@/lib/i18n/locale-prefix";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { screenImage } from "@/lib/branding/brand-image";
import { vectorOfPicture } from "@/lib/storage/vector-url";

interface PageProps { params: Promise<{ locale: string }> }

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "kioskScreen" });
  return { title: t("title") };
}

export default async function KioskPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: "kioskScreen" });
  const settings = await getSettingsLean();
  const routing = resolveLocaleRouting(settings.general);
  const enabledLocales = locales.filter((code) => routing.enabled.includes(code));
  return <KioskTerminal initialLocale={locale as Locale} enabledLocales={enabledLocales} defaultLocale={routing.storeDefault} brand={{ name: settings.general?.storeName || t("title"), logoUrl: kioskLogo(settings.general) }} />;
}

/** SVG logos (RC-4): the logo's sanitized vector while it still names the same upload as the logo, else the logo itself. */
function kioskLogo(general: { logoUrl?: string; logoVectorUrl?: string } | undefined): string | undefined {
  return screenImage(general?.logoUrl, vectorOfPicture(general?.logoUrl, general?.logoVectorUrl));
}
