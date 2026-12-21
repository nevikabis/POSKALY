"use client";

import { SmsSettingsTab } from "@/components/settings/sections/sms-settings-tab";
import { useSettingsContext } from "@/components/settings/settings-context";
import { SectionLoader } from "@/components/settings/section-loader";

export function SmsSettingsContent() {
  const {
    savedSettings,
    isSaving,
    isTestingSms,
    testSmsTo,
    setTestSmsTo,
    dirtySections,
    updateNestedField,
    saveSection,
    discardEdits,
    testSms,
  } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <SmsSettingsTab
          settings={loadedSettings}
          savedSettings={savedSettings ?? loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("sms")}
          isTestingSms={isTestingSms}
          testSmsTo={testSmsTo}
          setTestSmsTo={setTestSmsTo}
          updateNestedField={updateNestedField}
          onSave={() => saveSection("sms", loadedSettings.sms)}
          onDiscard={discardEdits}
          onTestSms={testSms}
        />
      )}
    </SectionLoader>
  );
}
