"use client";

import { announceHiddenNavFeature } from "@/components/layout/use-hidden-nav-features";
import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { MarketingSettingsTab } from "@/components/settings/sections/marketing-settings-tab";
import type { Settings } from "@/components/settings/types";
import { couponsSwitchedOnIn } from "@/lib/settings/sections/marketing";

export function MarketingSettingsContent() {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  // Only this section is saved; the menu follows the Coupons switch at once (the shell read it on the server).
  const save = async (loaded: Settings) => {
    const done = await saveSection("marketing", loaded.marketing ?? {});
    if (done) announceHiddenNavFeature("coupons", !couponsSwitchedOnIn(loaded.marketing));
    return done;
  };

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <MarketingSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("marketing")}
          updateField={updateNestedField}
          onSave={() => save(loadedSettings)}
        />
      )}
    </SectionLoader>
  );
}
