import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { taxSettingsPageData } from "@/lib/settings/page-data";
import type { TaxBranchSummary } from "@/components/settings/sections/tax/tax-branch-overrides-card";
import type { TaxGroupItem, TaxRateItem } from "@/components/settings/sections/tax/tax-types";
import { TaxSettingsContent } from "./tax-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Settings → Tax: everything under `settings.tax`. The prices-include-tax
 * switch shown here belongs to General, so it is editable only with
 * `settings.general` (the settings API checks each section it writes).
 */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "settings.tax");

  // Read here so the tables paint with the page; on a failed read the tab
  // loads them itself.
  const {
    initialRates,
    initialGroups,
    initialBranches,
  }: { initialRates: TaxRateItem[] | null; initialGroups: TaxGroupItem[] | null; initialBranches: TaxBranchSummary[] | null } =
    await taxSettingsPageData();

  return (
    <TaxSettingsContent
      canEditGeneral={hasPermission(session.user.permissions, "settings.general")}
      initialRates={initialRates}
      initialGroups={initialGroups}
      initialBranches={initialBranches}
    />
  );
}
