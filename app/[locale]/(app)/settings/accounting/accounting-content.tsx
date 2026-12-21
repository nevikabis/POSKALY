"use client";

import { announceHiddenNavFeature } from "@/components/layout/use-hidden-nav-features";
import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { AccountingSettingsTab, type AccountingSettingsOptions } from "@/components/settings/sections/accounting-settings-tab";
import { normalizeAccountingSettings } from "@/lib/settings/sections/accounting";

export function AccountingSettingsContent({ options }: { options: AccountingSettingsOptions }) {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <AccountingSettingsTab
          settings={loadedSettings}
          options={options}
          isSaving={isSaving}
          isDirty={dirtySections.has("accounting")}
          updateField={updateNestedField}
          onSave={async () => {
            const saved = await saveSection("accounting", loadedSettings.accounting ?? {});
            // The menu follows "Accountant tools in the menu" at once (the shell read it on the server).
            if (saved) announceHiddenNavFeature("accountantTools", !normalizeAccountingSettings(loadedSettings.accounting).accountantTools);
            return saved;
          }}
        />
      )}
    </SectionLoader>
  );
}
