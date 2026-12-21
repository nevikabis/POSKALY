"use client";

import { SectionLoader } from "@/components/settings/section-loader";
import { useReportUnsavedPanel, useSettingsContext } from "@/components/settings/settings-context";
import { TaxSettingsTab } from "@/components/settings/sections/tax-settings-tab";
import type { TaxGroupItem, TaxRateItem } from "@/components/settings/sections/tax/tax-types";
import type { Settings } from "@/components/settings/types";
import { useConfirmPricesIncludeTax } from "@/components/settings/use-confirm-prices-include-tax";
import type { TaxBranchSummary } from "@/components/settings/sections/tax/tax-branch-overrides-card";
import { useConfirmDefaultGroupChange } from "@/components/settings/use-confirm-default-tax-group";

/**
 * Settings → Tax. The save bar writes the `tax` section, and — in the same
 * request, only when it changed — `general.pricesIncludeTax`, which this page
 * shows beside the tax defaults. That switch is a General edit (the General
 * page marks it too); it also counts as this page's unsaved change.
 */
export function TaxSettingsContent(props: {
  canEditGeneral: boolean;
  initialRates: TaxRateItem[] | null;
  initialGroups: TaxGroupItem[] | null;
  initialBranches?: TaxBranchSummary[] | null;
}) {
  const { isSaving, dirtySections, updateNestedField, saveSection, saveSections, settings, savedSettings } =
    useSettingsContext();

  const pricesChanged =
    props.canEditGeneral &&
    Boolean(settings?.general?.pricesIncludeTax) !== Boolean(savedSettings?.general?.pricesIncludeTax);
  useReportUnsavedPanel("tax", pricesChanged);
  const confirmPricesIncludeTax = useConfirmPricesIncludeTax();
  const confirmDefaultGroupChange = useConfirmDefaultGroupChange();

  const save = async (loaded: Settings) => {
    const tax: NonNullable<Settings["tax"]> = loaded.tax ?? {};
    const taxData = {
      defaultTaxGroupId: tax.defaultTaxGroupId || null,
      rounding: tax.rounding === "line" ? "line" : "document",
      exemptReasons: (Array.isArray(tax.exemptReasons) ? tax.exemptReasons : [])
        .map((reason) => reason.trim())
        .filter(Boolean),
      // G1: the business's tax registration; G6: who may sell tax-free, and from which reasons.
      registrationLabel: (tax.registrationLabel ?? "").trim(),
      registrationNumber: (tax.registrationNumber ?? "").trim(),
      exemptPermission: tax.exemptPermission === "own" ? "own" : "discount",
      exemptReasonsOnly: tax.exemptReasonsOnly === true,
    };
    // G10: a new default re-taxes every product that takes its tax from it; say how many first.
    const savedDefault = savedSettings?.tax?.defaultTaxGroupId || null;
    if ((taxData.defaultTaxGroupId ?? null) !== savedDefault) {
      const confirmed = await confirmDefaultGroupChange(savedDefault, taxData.defaultTaxGroupId ?? null);
      if (!confirmed) return false;
    }
    if (pricesChanged) {
      const confirmed = await confirmPricesIncludeTax(
        Boolean(savedSettings?.general?.pricesIncludeTax),
        Boolean(loaded.general.pricesIncludeTax),
      );
      if (!confirmed) return false;
      return saveSections({
        tax: taxData,
        general: { pricesIncludeTax: Boolean(loaded.general.pricesIncludeTax) },
      });
    }
    return saveSection("tax", taxData);
  };

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <TaxSettingsTab
          settings={loadedSettings}
          isSaving={isSaving}
          isDirty={dirtySections.has("tax") || pricesChanged}
          canEditGeneral={props.canEditGeneral}
          savedDefaultGroupId={savedSettings?.tax?.defaultTaxGroupId || null}
          initialRates={props.initialRates}
          initialGroups={props.initialGroups}
          initialBranches={props.initialBranches}
          updateNestedField={updateNestedField}
          onSave={() => save(loadedSettings)}
        />
      )}
    </SectionLoader>
  );
}
