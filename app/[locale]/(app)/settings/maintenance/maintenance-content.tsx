"use client";

import { MaintenanceSettingsTab } from "@/components/settings/sections/maintenance-settings-tab";
import { useSettingsContext } from "@/components/settings/settings-context";
import { SectionLoader } from "@/components/settings/section-loader";
import { BackgroundJobsPanel } from "@/components/settings/sections/background-jobs-panel";

export function MaintenanceSettingsContent() {
  const { isSaving, dirtySections, updateNestedField, saveSection } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <div className="space-y-4">
          <MaintenanceSettingsTab
            settings={loadedSettings}
            isSaving={isSaving}
            isDirty={dirtySections.has("maintenance")}
            updateNestedField={updateNestedField}
            onSave={() => saveSection("maintenance", loadedSettings.maintenance || {})}
          />
          {/* N1: the scheduled jobs and the scheduler's lines. */}
          <BackgroundJobsPanel />
        </div>
      )}
    </SectionLoader>
  );
}
