"use client";

import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { LoyaltySettingsTab } from "@/components/settings/sections/loyalty-settings-tab";

export function LoyaltySettingsContent() {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <LoyaltySettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("loyalty")}
          updateField={updateNestedField}
          onSave={() => saveSection("loyalty", loadedSettings.loyalty ?? {})}
        />
      )}
    </SectionLoader>
  );
}
