"use client";

import { announceHiddenNavFeature } from "@/components/layout/use-hidden-nav-features";
import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { QuotationsSettingsTab } from "@/components/settings/sections/quotations-settings-tab";
import type { Settings } from "@/components/settings/types";
import { quotationsSwitchedOn } from "@/lib/settings/sections/quotations";

export function QuotationsSettingsContent() {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  // Only this section is saved; the menu follows the switch at once (the shell read it on the server).
  const save = async (loaded: Settings) => {
    const done = await saveSection("quotations", loaded.quotations ?? {});
    if (done) announceHiddenNavFeature("quotations", !quotationsSwitchedOn(loaded.quotations));
    return done;
  };

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <QuotationsSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("quotations")}
          updateField={updateNestedField}
          onSave={() => save(loadedSettings)}
        />
      )}
    </SectionLoader>
  );
}
