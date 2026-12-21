"use client";

import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { NumberingSettingsTab } from "@/components/settings/sections/numbering-settings-tab";

export function NumberingSettingsContent() {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <NumberingSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("numbering")}
          updateField={updateNestedField}
          onSave={() => saveSection("numbering", loadedSettings.numbering ?? {})}
        />
      )}
    </SectionLoader>
  );
}
