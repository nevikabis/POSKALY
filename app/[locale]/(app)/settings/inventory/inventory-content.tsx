"use client";

import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { InventorySettingsTab } from "@/components/settings/sections/inventory-settings-tab";

export function InventorySettingsContent() {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <InventorySettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("inventory")}
          updateField={updateNestedField}
          onSave={() => saveSection("inventory", loadedSettings.inventory ?? {})}
        />
      )}
    </SectionLoader>
  );
}
