import { getTranslations } from "next-intl/server";
import { ModuleOffState } from "@/components/common/module-off-state";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { requireSession } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

export default async function Unavailable({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const { user } = await requireSession(locale);
  const t = await getTranslations({ locale, namespace: "shell.partOff" });
  const tRoot = await getTranslations({ locale });
  const text = (key: string, fallback: string) => (tRoot.has(key as never) ? tRoot(key as never) : fallback);
  const canEdit = hasPermission(user.permissions, "settings.inventory");
  // The same switched-off page as every module that is off: the page's own title, then one neutral card.
  return (
    <ModuleOffState
      pageTitle={t.has("title") ? t("title") : "Not available"}
      title={t("headingSettings")}
      description={t(canEdit ? "settingsOwner" : "settingsMember")}
      onLabel={text("moduleOff.on", "On")}
      offLabel={text("moduleOff.off", "Off")}
      turnOn={
        canEdit ? (
          <Button asChild>
            <Link href="/settings/inventory">{t("inventorySettings")}</Link>
          </Button>
        ) : undefined
      }
    />
  );
}
