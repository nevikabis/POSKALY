"use client";

import { announceHiddenNavFeature } from "@/components/layout/use-hidden-nav-features";
import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { RestaurantSettingsTab } from "@/components/settings/sections/restaurant-settings-tab";
import type { Settings } from "@/components/settings/types";
import { useConfirmRestaurantOff, useRefuseRestaurantOff } from "@/components/settings/use-confirm-restaurant-off";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import { restaurantSwitchedOn } from "@/lib/settings/sections/restaurant";

/** The orders open on the floor, or null when they could not be read (the save then asks and the server decides). */
async function openTabsNow(): Promise<number | null> {
  try {
    return (await restaurantApi.setupStatus()).openTabs ?? null;
  } catch {
    return null;
  }
}

export function RestaurantSettingsContent({ readOnly }: { readOnly: boolean }) {
  const { dirtySections, isSaving, saveSection, savedSettings, updateNestedField } = useSettingsContext();
  const confirmOff = useConfirmRestaurantOff();
  const refuseOff = useRefuseRestaurantOff();

  // Switching the restaurant off is refused while orders are open (O4), and otherwise asks first; the menu follows the switch
  // at once (the shell read it on the server).
  const save = async (loaded: Settings) => {
    const on = restaurantSwitchedOn(loaded.restaurant);
    const switchingOff = restaurantSwitchedOn(savedSettings?.restaurant) && !on;
    if (switchingOff) {
      const open = await openTabsNow();
      if (open !== null && open > 0) {
        await refuseOff(open);
        return false;
      }
      if (!(await confirmOff())) return false;
    }
    const done = await saveSection("restaurant", loaded.restaurant ?? {});
    if (done) announceHiddenNavFeature("restaurant", !on);
    return done;
  };

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <RestaurantSettingsTab
          settings={loadedSettings}
          readOnly={readOnly}
          isSaving={isSaving}
          isDirty={dirtySections.has("restaurant")}
          updateField={updateNestedField}
          onSave={() => save(loadedSettings)}
        />
      )}
    </SectionLoader>
  );
}
