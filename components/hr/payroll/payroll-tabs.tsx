"use client";

import { Banknote } from "@/components/icons/i/banknote";
import { Gift } from "@/components/icons/i/gift";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Landmark } from "@/components/icons/i/landmark";
import { Percent } from "@/components/icons/i/percent";
import { PiggyBank } from "@/components/icons/i/piggy-bank";
import { Shuffle } from "@/components/icons/i/shuffle";
import { TrendingUp } from "@/components/icons/i/trending-up";
import { useTranslations } from "next-intl";
import { HrTabs, type HrTab } from "@/components/hr/hr-tabs";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { AdvancesTab } from "./advances-tab";
import { BonusTab } from "./bonus-tab";
import { CommissionRulesTab } from "./commission-rules-tab";
import { PayChangesTab } from "./pay-changes-tab";
import { PayRunsTab } from "./pay-runs-tab";
import { PfTab } from "./pf-tab";
import { TaxTab } from "./tax-tab";
import { VariablePayTab } from "./variable-pay-tab";

/**
 * HR → Payroll (§4.0, hr.view_pay): Pay runs (W2-B), Advances (W1-D), Commission rules (W1-E).
 * HRM2 (docs/HRM2_PLAN.md §4.0, §6.2): Bonus, Variable pay, Tax, PF and Pay changes, each only
 * while its feature is switched on, built by its own tab.
 */
export function PayrollTabs({ permissions, features = [], initialTab }: HrContentProps & { initialTab?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const props = { permissions, features };
  const tabs: HrTab[] = [
    { key: "pay-runs", label: tSafe("hr.common.tabs.payRuns", "Pay runs"), icon: Banknote, content: <PayRunsTab {...props} /> },
    ...(features.includes("bonus") ? [{ key: "bonus", label: tSafe("hr.common.tabs.bonus", "Bonus"), icon: Gift, content: <BonusTab {...props} /> }] : []),
    ...(features.includes("variablePay")
      ? [{ key: "variable-pay", label: tSafe("hr.common.tabs.variablePay", "Variable pay"), icon: Shuffle, content: <VariablePayTab {...props} /> }]
      : []),
    { key: "advances", label: tSafe("hr.common.tabs.advances", "Advances"), icon: HandCoins, content: <AdvancesTab permissions={permissions} /> },
    {
      key: "commission",
      label: tSafe("hr.common.tabs.commissionRules", "Commission rules"),
      icon: Percent,
      content: <CommissionRulesTab permissions={permissions} />,
    },
    ...(features.includes("tax") ? [{ key: "tax", label: tSafe("hr.common.tabs.tax", "Tax"), icon: Landmark, content: <TaxTab {...props} /> }] : []),
    ...(features.includes("pf") ? [{ key: "pf", label: tSafe("hr.common.tabs.pf", "Provident fund"), icon: PiggyBank, content: <PfTab {...props} /> }] : []),
    ...(features.includes("payChanges")
      ? [{ key: "pay-changes", label: tSafe("hr.common.tabs.payChanges", "Pay changes"), icon: TrendingUp, content: <PayChangesTab {...props} /> }]
      : []),
  ];
  return <HrTabs testId="hr-payroll-tabs" initialTab={initialTab} tabs={tabs} />;
}
