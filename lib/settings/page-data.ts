import "server-only";

import { branchTaxSummaries, listTaxGroups, listTaxRates } from "@/lib/tax/tax-admin";

/**
 * Settings → Tax: the rates, the groups and the branches (for their tax
 * overrides, G14), read with the page so the tables paint with it. Each null
 * on a failed read; the tab then loads them itself.
 */
export async function taxSettingsPageData() {
  try {
    const [initialRates, initialGroups, initialBranches] = await Promise.all([listTaxRates(), listTaxGroups(), branchTaxSummaries()]);
    return { initialRates, initialGroups, initialBranches };
  } catch {
    return { initialRates: null, initialGroups: null, initialBranches: null };
  }
}
