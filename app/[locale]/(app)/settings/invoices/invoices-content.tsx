"use client";

import { LockKeyhole } from "@/components/icons/i/lock-keyhole";
import { useTranslations } from "next-intl";
import { InvoiceTemplateManager } from "@/components/invoice-templates/manager";
import { seedPrintWords } from "@/components/invoice-templates/preview/use-print-words";
import { useSettingsContext } from "@/components/settings/settings-context";
import { useBranchLimitedSettings } from "@/components/settings/settings-shell";
import { WarningBanner } from "@/components/ui/warning-banner";
import type { PresetOptions } from "@/lib/invoice-templates/presets";
import type { PrintWords } from "@/lib/invoice-templates/words";

/**
 * The manager is read-only in demo mode, for an account limited to some
 * branches (templates apply at every branch, as the business's settings do),
 * and while the settings load. The shell leaves this page out of its blanket
 * lock so the tabs, Edit and Preview stay open; the branch banner is said
 * here, as Storage says it for its form.
 */
export function InvoiceTemplatesContent({ words, presetOptions }: { words: PrintWords; presetOptions: PresetOptions }) {
  seedPrintWords(words);
  const t = useTranslations("admin.settings");
  const { isDemoMode, isLoading } = useSettingsContext();
  const branchLimited = useBranchLimitedSettings();
  return (
    <>
      {branchLimited && (
        <WarningBanner icon={LockKeyhole} title={t("wholeBusinessOnly.title")} className="mb-4">
          {t("wholeBusinessOnly.message")}
        </WarningBanner>
      )}
      <InvoiceTemplateManager readOnly={isDemoMode || isLoading || branchLimited} presetOptions={presetOptions} />
    </>
  );
}
