"use client";

import { announceHiddenNavFeature } from "@/components/layout/use-hidden-nav-features";
import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { GiftCardsSettingsTab } from "@/components/settings/sections/gift-cards-settings-tab";
import type { Settings } from "@/components/settings/types";
import { useConfirmGiftCardsNotTaken, useConfirmGiftCardsOff } from "@/components/settings/use-confirm-gift-cards-not-taken";
import { giftCardsSwitchedOn } from "@/lib/settings/sections/gift-cards";

export function GiftCardsSettingsContent() {
  const { dirtySections, isSaving, saveSection, savedSettings, updateNestedField } = useSettingsContext();
  const confirmGiftCardsNotTaken = useConfirmGiftCardsNotTaken();
  const confirmGiftCardsOff = useConfirmGiftCardsOff();

  // Switching gift cards off asks first (2026-10-27); otherwise R4: switching
  // "Accept gift cards as payment" off asks. Only this section is saved.
  const save = async (loaded: Settings) => {
    const saved = savedSettings ?? loaded;
    const on = giftCardsSwitchedOn(loaded.giftCards);
    const switchingOff = giftCardsSwitchedOn(saved.giftCards) && !on;
    const confirmed = switchingOff
      ? await confirmGiftCardsOff()
      : await confirmGiftCardsNotTaken(saved, { ...saved, giftCards: loaded.giftCards });
    const done = confirmed && (await saveSection("giftCards", loaded.giftCards ?? {}));
    // The menu follows the switch at once (the shell read it on the server).
    if (done) announceHiddenNavFeature("giftCards", !on);
    return done;
  };

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <GiftCardsSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("giftCards")}
          updateField={updateNestedField}
          onSave={() => save(loadedSettings)}
        />
      )}
    </SectionLoader>
  );
}
