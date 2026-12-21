"use client";

import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { TendersSettingsTab } from "@/components/settings/sections/tenders-settings-tab";
import type { Settings } from "@/components/settings/types";
import { useConfirmGiftCardsNotTaken } from "@/components/settings/use-confirm-gift-cards-not-taken";

export function TendersSettingsContent() {
  const { dirtySections, isSaving, saveSection, savedSettings, updateNestedField } = useSettingsContext();
  const confirmGiftCardsNotTaken = useConfirmGiftCardsNotTaken();

  // R4: switching Gift card off asks first while cards still hold money; only this section is saved.
  const save = async (loaded: Settings) => {
    const saved = savedSettings ?? loaded;
    const confirmed = await confirmGiftCardsNotTaken(saved, { ...saved, tenders: loaded.tenders });
    return confirmed && saveSection("tenders", loaded.tenders ?? {});
  };

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <TendersSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("tenders")}
          updateField={updateNestedField}
          onSave={() => save(loadedSettings)}
        />
      )}
    </SectionLoader>
  );
}
