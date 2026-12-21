"use client";

import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { NotificationsSettingsTab } from "@/components/settings/sections/notifications-settings-tab";

export function NotificationsSettingsContent({ canOpenTemplates = false }: { canOpenTemplates?: boolean }) {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <NotificationsSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("notifications")}
          updateField={updateNestedField}
          onSave={() => saveSection("notifications", loadedSettings.notifications ?? {})}
          canOpenTemplates={canOpenTemplates}
        />
      )}
    </SectionLoader>
  );
}
