"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { addonSwitchable, NAMED_ADDONS, type BusinessAddon } from "@/lib/business-type/addon-view";

/**
 * Posmic D-854, moved by D-855: the Owner's switch for an add-on of their business type (a restaurant's catering,
 * `POST /api/business/addons`). It sits on the add-on's own settings page (Catering → Settings while catering is on,
 * Settings → Catering while it is off). After a switch the page goes to `landing` (Settings → Catering, which opens
 * Catering → Settings while it is on and this switch while it is off) and everything is read again, so the menus show or
 * drop the add-on's screens at once.
 */
export function BusinessAddonSwitch({ addon, landing }: { addon: BusinessAddon; landing: string }) {
  const t = useTranslations("businessType");
  const router = useRouter();
  const [switching, setSwitching] = useState(false);

  const named = (NAMED_ADDONS as readonly string[]).includes(addon.key);
  const name = named ? t(`addons.${addon.key}.name`) : addon.name;
  const about = named ? t(`addons.${addon.key}.description`) : null;

  async function flip(on: boolean) {
    if (switching) return;
    setSwitching(true);
    try {
      const result = (await native(api.POST("/api/business/addons", { body: { addon: addon.key, on } }))) as { on: boolean };
      toast.success(result.on ? t("addons.switchedOn", { name }) : t("addons.switchedOff", { name }));
      router.replace(landing);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, t("addons.failed")));
    } finally {
      setSwitching(false);
    }
  }

  return (
    <section className="flex items-start justify-between gap-4 rounded-xl border bg-card p-4 shadow-xs" data-addon={addon.key} data-addon-state={addon.on ? "on" : "off"}>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{name}</h2>
          <Badge variant={addon.on ? "default" : "secondary"}>{addon.on ? t("addons.on") : t("addons.off")}</Badge>
        </div>
        {about ? <p className="text-sm text-muted-foreground">{about}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {switching ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
        <Switch
          checked={addon.on}
          disabled={!addonSwitchable(addon) || switching}
          onCheckedChange={(on) => void flip(on)}
          aria-label={t("addons.switchLabel", { name })}
          data-addon-switch={addon.key}
        />
      </div>
    </section>
  );
}
