import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { BusinessAddonSwitch } from "@/components/business-type/business-addon-switch";
import { SettingsTabHeader } from "@/components/settings/sections/settings-tab-header";
import { requirePermission } from "@/lib/access/page-guard";
import { hasFeature } from "@/lib/business-type";
import { addonSwitchPageOf } from "@/lib/business-type/addon-view";
import { readBusinessAddon } from "@/lib/business-type/addons";
import { localeHref } from "@/lib/i18n/locale-routing";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Posmic D-854, D-855: Settings → Catering. While catering is on it opens catering's own rules, Catering → Settings (capacity,
 * advances, cancellation), as Settings → Hotel opens Hotel → Settings; the Owner's switch that turns catering off sits there.
 * While it is off, a restaurant's Owner finds the switch that turns it on here. Anyone else, or a type with no catering
 * switch, gets a 404.
 */
export default async function CateringSettingsEntry({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "catering.manage");
  if (await hasFeature("catering.events")) redirect(await localeHref(locale, "/catering/settings"));
  const addon = session.user.isOwner === true ? await readBusinessAddon("catering") : null;
  if (!addon) notFound();
  const t = await getTranslations({ locale, namespace: "businessType" });
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6" data-catering-switch-page="">
      <SettingsTabHeader title={t("addons.catering.name")} description={t("addons.description")} />
      <BusinessAddonSwitch addon={addon} landing={addonSwitchPageOf("catering")!} />
    </div>
  );
}
