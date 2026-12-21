"use client";

import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { GeneralSettingsTab } from "@/components/settings/sections/general-settings-tab";
import type { Settings } from "@/components/settings/types";
import { useConfirmCurrencyChange } from "@/components/settings/use-confirm-currency-change";
import { useConfirmPricesIncludeTax } from "@/components/settings/use-confirm-prices-include-tax";

export function GeneralSettingsContent() {
  const { dirtySections, fieldErrors, isSaving, saveSection, savedSettings, updateNestedField } =
    useSettingsContext();
  const confirmPricesIncludeTax = useConfirmPricesIncludeTax();
  const confirmCurrencyChange = useConfirmCurrencyChange();

  const save = async (loaded: Settings) => {
    const confirmed =
      (await confirmCurrencyChange(savedSettings?.general?.defaultCurrency, loaded.general.defaultCurrency)) &&
      (await confirmPricesIncludeTax(
        Boolean(savedSettings?.general?.pricesIncludeTax),
        Boolean(loaded.general.pricesIncludeTax),
      ));
    return confirmed && saveSection("general", loaded.general);
  };

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <GeneralSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("general")}
          errors={fieldErrors}
          updateNestedField={updateNestedField}
          onSave={() => save(loadedSettings)}
        />
      )}
    </SectionLoader>
  );
}
