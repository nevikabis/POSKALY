"use client";

import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { PosSettingsTab } from "@/components/settings/sections/pos-settings-tab";

export function PosSettingsContent() {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <PosSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("pos")}
          updateField={updateNestedField}
          onSave={() => saveSection("pos", loadedSettings.pos ?? {})}
        />
      )}
    </SectionLoader>
  );
}
