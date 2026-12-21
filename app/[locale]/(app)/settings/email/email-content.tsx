"use client";

import { EmailSettingsTab } from "@/components/settings/sections/email-settings-tab";
import { useSettingsContext } from "@/components/settings/settings-context";
import { SectionLoader } from "@/components/settings/section-loader";
import { useSession } from "@/lib/auth/auth-client";

export function EmailSettingsContent() {
  const {
    savedSettings,
    isSaving,
    isTestingEmail,
    dirtySections,
    updateNestedField,
    saveSection,
    discardEdits,
    testSmtp,
  } = useSettingsContext();
  // The test email goes to the signed-in account unless they type another.
  const { data: session } = useSession();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <EmailSettingsTab
          settings={loadedSettings}
          savedSettings={savedSettings ?? loadedSettings}
          isSaving={isSaving}
          isEmailDirty={dirtySections.has("email")}
          isTestingEmail={isTestingEmail}
          adminEmail={session?.user?.email ?? ""}
          updateNestedField={updateNestedField}
          onSave={() => saveSection("email", loadedSettings.email)}
          onDiscard={discardEdits}
          onTestSmtp={(to) => testSmtp(to)}
        />
      )}
    </SectionLoader>
  );
}
