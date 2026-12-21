"use client";

import { InvoiceTemplatesEntryCard } from "@/components/invoice-templates/entry-card";
import { SectionLoader } from "@/components/settings/section-loader";
import { useSettingsContext } from "@/components/settings/settings-context";
import { ReceiptSettingsTab } from "@/components/settings/sections/receipt-settings-tab";

export function ReceiptSettingsContent({ restaurantOn }: { restaurantOn: boolean }) {
  const { dirtySections, isSaving, saveSection, updateNestedField } = useSettingsContext();

  return (
    <SectionLoader>
      {(loadedSettings) => (
        <>
          <ReceiptSettingsTab
            settings={loadedSettings}
            restaurantOn={restaurantOn}
            isSaving={isSaving}
            isDirty={dirtySections.has("receipt")}
            updateField={updateNestedField}
            onSave={() => saveSection("receipt", loadedSettings.receipt ?? {})}
          />
          {/* The receipt's whole design, and the sale invoice's, live on Invoice templates. */}
          <InvoiceTemplatesEntryCard />
        </>
      )}
    </SectionLoader>
  );
}
