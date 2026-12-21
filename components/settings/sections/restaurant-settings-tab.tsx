"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { RestaurantSetupChecklist } from "@/components/restaurant/restaurant-setup-checklist";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/settings/fields/segmented";
import { SettingList, SettingRow, SettingSwitchItem, SettingUnit } from "@/components/settings/fields/setting-row";
import type { Settings } from "@/components/settings/types";
import { KITCHEN_LATE_MINUTES } from "@/lib/restaurant/restaurant-values";
import { normalizeRestaurantSettings, ONLINE_BUSY_MINUTES, ONLINE_STORE_STATUSES, RESTAURANT_TILL_STARTS } from "@/lib/settings/sections/restaurant";
import { RestaurantChargesCard } from "./restaurant-charges-card"; // rst-t3
import { RestaurantServiceCard } from "./restaurant-service-card";
import { RestaurantPeriodsCard } from "./restaurant-periods-card"; // rst-t5
// --- rst-t6 ---
import { QrSettingsCard } from "@/components/restaurant/qr/qr-settings-card";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

/** The minutes as typed, or null when they are not a whole number the kitchen display accepts. */
function lateMinutesOf(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const minutes = Number(trimmed);
  return minutes >= KITCHEN_LATE_MINUTES.min && minutes <= KITCHEN_LATE_MINUTES.max ? minutes : null;
}

/**
 * Settings → Restaurant (docs/port-v1.1/ui-spec.md section 6; Posmic's restaurant-settings-tab, cut to the v1.1 keys): the
 * one switch for the restaurant module, which is off for a new business and after an upgrade, and while it is on, what
 * the kitchen display and the till read: "Late after", whether counter sales go to the kitchen, whether the kitchen accepts a ticket first and the courses (restaurant-service-card.tsx), where the till opens,
 * whether a new tab asks how many guests sit at it and whether a table waits to be cleared. The set-up checklist opens
 * the tab while the restaurant is on. Off, the cards under the switch are not drawn; their values are kept.
 *
 * `readOnly` is for an account that sees the tab without `settings.restaurant` (a manager): everything is shown, nothing
 * changes and there is no save bar. Switching off asks first (use-confirm-restaurant-off.ts).
 */
export function RestaurantSettingsTab(props: {
  settings: Settings;
  readOnly?: boolean;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const t = useTranslations("restaurant.settings");
  const tc = useTranslations("common");
  const { updateField, readOnly = false } = props;
  const restaurant = normalizeRestaurantSettings(props.settings.restaurant);
  // "Late after" as typed: null shows the saved value. A number the display would refuse is said on leaving the field and
  // blocks the save, so the bar never saves a value other than the one on the screen.
  const [lateDraft, setLateDraft] = useState<string | null>(null);
  const [lateInvalid, setLateInvalid] = useState(false);

  const typeLate = (text: string) => {
    setLateDraft(text);
    const minutes = lateMinutesOf(text);
    if (minutes !== null) {
      setLateInvalid(false);
      if (minutes !== restaurant.kitchenLateMinutes) updateField("restaurant.kitchenLateMinutes", minutes);
    }
  };
  const leaveLate = () => {
    if (lateDraft === null) return;
    if (lateMinutesOf(lateDraft) === null) setLateInvalid(true);
    else setLateDraft(null);
  };

  const tillOptions = RESTAURANT_TILL_STARTS.map((start) => ({ id: start, label: t(`till.starts.${start}`) }));

  return (
    <div className="space-y-4" data-restaurant-settings="">
      <SettingsTabHeader title={t("title")} description={t("description")} />

      {readOnly ? (
        <p className="text-sm text-muted-foreground" data-restaurant-read-only="">
          {t("readOnly")}
        </p>
      ) : null}

      {restaurant.enabled ? <RestaurantSetupChecklist /> : null}

      <fieldset disabled={readOnly} className="min-w-0 space-y-4 border-0 p-0">
        <Card>
          <CardContent>
            <SettingList>
              <SettingSwitchItem
                title={t("restaurant.title")}
                description={t("restaurant.description")}
                checked={restaurant.enabled}
                onCheckedChange={(on) => updateField("restaurant.enabled", on)}
              />
            </SettingList>
            {restaurant.enabled ? null : (
              <p className="mt-3 text-sm text-muted-foreground" data-restaurant-off-hint="">
                {t("restaurant.offHint")}
              </p>
            )}
          </CardContent>
        </Card>

        {restaurant.enabled ? (
          <>
            <Card data-restaurant-kitchen="">
              <CardHeader>
                <CardTitle>{t("kitchen.title")}</CardTitle>
              </CardHeader>
              <CardContent>
                <SettingList>
                  <SettingRow inputId="restaurant-late-after" label={t("kitchen.lateAfter")} hint={t("kitchen.lateAfterHint")} align="start">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <Input
                          id="restaurant-late-after"
                          inputMode="numeric"
                          className="w-24"
                          value={lateDraft ?? String(restaurant.kitchenLateMinutes)}
                          onChange={(event) => typeLate(event.target.value)}
                          onBlur={leaveLate}
                          aria-invalid={lateInvalid || undefined}
                          aria-describedby={lateInvalid ? "restaurant-late-after-error" : undefined}
                        />
                        <SettingUnit>{t("kitchen.minutes")}</SettingUnit>
                      </div>
                      {lateInvalid ? (
                        <p id="restaurant-late-after-error" role="alert" className="text-sm text-destructive">
                          {t("kitchen.lateAfterInvalid", { min: KITCHEN_LATE_MINUTES.min, max: KITCHEN_LATE_MINUTES.max })}
                        </p>
                      ) : null}
                    </div>
                  </SettingRow>
                  <SettingSwitchItem
                    title={t("kitchen.counterTickets")}
                    description={t("kitchen.counterTicketsHint")}
                    checked={restaurant.counterTickets}
                    onCheckedChange={(on) => updateField("restaurant.counterTickets", on)}
                  />
                  {/* rst-t4: the order number on the receipt (CG-KP), and on a table's sale too (RCP, D-676). */}
                  <SettingSwitchItem
                    title={t("kitchen.receiptOrderNumber")}
                    description={t("kitchen.receiptOrderNumberHint")}
                    checked={restaurant.receiptOrderNumber}
                    onCheckedChange={(on) => updateField("restaurant.receiptOrderNumber", on)}
                  />
                  <SettingSwitchItem
                    title={t("kitchen.tableOrderNumber")}
                    description={t("kitchen.tableOrderNumberHint")}
                    checked={restaurant.tableOrderNumber}
                    onCheckedChange={(on) => updateField("restaurant.tableOrderNumber", on)}
                  />
                </SettingList>
              </CardContent>
            </Card>

            {/* --- rst-t4 --- (posmic RUX O2): delivery orders: live, paused or busy (more minutes), and auto-accept. */}
            <Card data-restaurant-deliveries="">
              <CardHeader>
                <CardTitle>{t("deliveries.title")}</CardTitle>
              </CardHeader>
              <CardContent>
                <SettingList>
                  <SettingRow label={t("deliveries.status")} hint={t("deliveries.statusHint")}>
                    <span id="restaurant-online-status-label" className="sr-only">
                      {t("deliveries.status")}
                    </span>
                    <Segmented
                      labelledBy="restaurant-online-status-label"
                      className="w-full grid-cols-3"
                      value={restaurant.onlineStatus}
                      options={ONLINE_STORE_STATUSES.map((id) => ({ id, label: t(`deliveries.statuses.${id}`) }))}
                      onChange={(status) => updateField("restaurant.onlineStatus", status)}
                    />
                  </SettingRow>
                  {restaurant.onlineStatus === "busy" ? (
                    <SettingRow inputId="restaurant-busy-minutes" label={t("deliveries.busyMinutes")} hint={t("deliveries.busyMinutesHint")}>
                      <div className="flex items-center gap-2">
                        <Input
                          id="restaurant-busy-minutes"
                          inputMode="numeric"
                          className="w-24"
                          value={String(restaurant.onlineBusyMinutes)}
                          onChange={(event) => {
                            const minutes = Number(event.target.value.replace(/[^0-9]/g, "") || 0);
                            updateField("restaurant.onlineBusyMinutes", Math.min(ONLINE_BUSY_MINUTES.max, Math.max(ONLINE_BUSY_MINUTES.min, minutes)));
                          }}
                        />
                        <SettingUnit>{t("kitchen.minutes")}</SettingUnit>
                      </div>
                    </SettingRow>
                  ) : null}
                  <SettingSwitchItem
                    title={t("deliveries.autoAccept")}
                    description={t("deliveries.autoAcceptHint")}
                    checked={restaurant.onlineAutoAccept}
                    onCheckedChange={(on) => updateField("restaurant.onlineAutoAccept", on)}
                  />
                </SettingList>
              </CardContent>
            </Card>

            <RestaurantServiceCard settings={restaurant} updateField={updateField} />
            {/* rst-t3: the service charge and the tip percentages. */}
            <RestaurantChargesCard settings={restaurant} updateField={updateField} />
            {/* --- rst-t5 --- service periods and the bookings' rules. */}
            <RestaurantPeriodsCard settings={restaurant} updateField={updateField} readOnly={readOnly} />

            {/* --- rst-t6 --- */}
            <QrSettingsCard settings={restaurant} updateField={updateField} />

            <Card data-restaurant-till="">
              <CardHeader>
                <CardTitle>{t("till.title")}</CardTitle>
              </CardHeader>
              <CardContent>
                <SettingList>
                  <SettingRow label={t("till.start")} hint={t("till.startHint")}>
                    <Segmented
                      labelledBy="restaurant-till-start-label"
                      className="w-full grid-cols-2"
                      value={restaurant.tillStart}
                      options={tillOptions}
                      onChange={(start) => updateField("restaurant.tillStart", start)}
                    />
                  </SettingRow>
                  <SettingSwitchItem
                    title={t("till.askGuests")}
                    description={t("till.askGuestsHint")}
                    checked={restaurant.askGuests}
                    onCheckedChange={(on) => updateField("restaurant.askGuests", on)}
                  />
                  <SettingSwitchItem
                    title={t("till.clearTables")}
                    description={t("till.clearTablesHint")}
                    checked={restaurant.clearTables}
                    onCheckedChange={(on) => updateField("restaurant.clearTables", on)}
                  />
                </SettingList>
              </CardContent>
            </Card>
          </>
        ) : null}
      </fieldset>

      {readOnly ? null : (
        <StickySaveFooter label={tc("save")} isSaving={props.isSaving} isDirty={props.isDirty} disabled={lateInvalid || props.isSaving || !props.isDirty} onSave={props.onSave} />
      )}
    </div>
  );
}
