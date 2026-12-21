import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { DownloadPage } from "@/components/digital/download-page";
import type { PublicDownload } from "@/components/digital/digital-client";
import { PublicWhiteLabelProvider } from "@/components/patterns/public-white-label";
import { hasFeature } from "@/lib/business-type";
import { readDownload } from "@/lib/digital/download";
import { getSettings } from "@/lib/settings/settings-store";

interface PageProps {
  params: Promise<{ locale: string; token: string }>;
}

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale });
  const title = t.has("cg3Dg.public.pageTitle") ? t("cg3Dg.public.pageTitle") : "Your purchase";
  // A tokenised page: never indexed (K16 page facts).
  return { title, robots: { index: false, follow: false } };
}

/**
 * BT port wave 3: posmic's download page (`/{handle}/download/{token}`) at `/download/{token}`, signed out. The shop's
 * name, logo and colour from Settings; the purchase is read once here and then by the browser, by the token alone.
 * Opening it counts nothing; a download does. With "Digital goods" off the link shows the error state.
 */
export default async function DownloadRoute({ params }: PageProps) {
  const { locale, token } = await params;
  setRequestLocale(locale);
  const settings = await getSettings();
  let initial: PublicDownload | null = null;
  try {
    if (await hasFeature("digital")) initial = (await readDownload(token)) as unknown as PublicDownload;
  } catch {
    // The browser reads it again (and shows the error state with "Try again").
  }
  const contact = {
    ...(settings.general.storeAddress ? { address: settings.general.storeAddress } : {}),
    ...(settings.general.storePhone ? { phone: settings.general.storePhone } : {}),
    ...(settings.general.storeEmail ? { email: settings.general.storeEmail } : {}),
  };
  return (
    <PublicWhiteLabelProvider on>
      <DownloadPage
        handle=""
        token={token}
        locale={locale}
        initial={initial}
        shop={{
          name: settings.general.storeName || "",
          ...(settings.general.logoUrl ? { logoUrl: settings.general.logoUrl } : {}),
          ...(settings.appearance?.primaryColor ? { primaryColor: settings.appearance.primaryColor } : {}),
          ...(settings.appearance?.brandColorDark ? { primaryColorDark: settings.appearance.brandColorDark } : {}),
          ...(Object.keys(contact).length ? { contact } : {}),
          homeHref: "/",
        }}
      />
    </PublicWhiteLabelProvider>
  );
}
