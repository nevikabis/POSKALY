import type { ReactNode } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { B2bProvider } from "@/components/b2b/portal/b2b-provider";
import { PublicWhiteLabelProvider } from "@/components/patterns/public-white-label";
import { hasFeature } from "@/lib/business-type";
import { getSettings } from "@/lib/settings/settings-store";

interface LayoutProps {
  children: ReactNode;
  params: Promise<{ locale: string }>;
}

export const dynamic = "force-dynamic";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * BT port wave 3: posmic's B2B ordering pages (`/{handle}/b2b`) at `/b2b`, signed out of the staff app. The provider
 * holds the buyer's session (the business's http-only cookie, never a staff session) and cart; the shop's name is
 * Settings' business name. Not there (404) while Settings → POS "B2B portal" is off.
 */
export default async function B2bLayout({ children, params }: LayoutProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  if (!(await hasFeature("b2b"))) notFound();
  const settings = await getSettings();
  return (
    <PublicWhiteLabelProvider on>
      <B2bProvider handle="" storeName={settings.general.storeName || ""}>
        {children}
      </B2bProvider>
    </PublicWhiteLabelProvider>
  );
}
