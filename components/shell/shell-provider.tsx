"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { useAppSettings } from "@/providers/app-settings-provider";
import { useOpenFeatures } from "@/lib/business-type/open-features-store";
import { PLAN_FEATURE } from "@/lib/plans/plan-features";

/**
 * BT port wave 8: posmic's shell context (components/shell/shell-provider.tsx), as the restaurant's screens read it.
 * Posify has one shop and no plans: the restaurant's screens open only for a restaurant business (the pages' guard),
 * and inside it every feature this port carries is on. Tips and QR ordering are not ported, so they read as off.
 */

export interface ShellContextValue {
  handle: string | null;
  industry?: string;
  businessName: string;
  timezone: string;
  country: string | null;
  modules: readonly string[];
  features: readonly string[];
}

const FEATURES: readonly string[] = [PLAN_FEATURE.tableService, PLAN_FEATURE.kitchenDisplay, PLAN_FEATURE.bookings, PLAN_FEATURE.delivery];

const ShellIndustryContext = createContext<{ industry: string; openFeatures: readonly string[] } | undefined>(undefined);

export function ShellIndustryProvider({ industry, openFeatures, children }: { industry: string; openFeatures: readonly string[]; children: ReactNode }) {
  const value = useMemo(() => ({ industry, openFeatures }), [industry, openFeatures]);
  return <ShellIndustryContext.Provider value={value}>{children}</ShellIndustryContext.Provider>;
}

export function useShell(): ShellContextValue {
  const settings = useAppSettings();
  const shell = useContext(ShellIndustryContext);
  // BT port wave 2: the business-type features open for the shop, as the page handed them (`<OpenFeatures>`).
  const tillFeatures = useOpenFeatures();
  const open = shell?.openFeatures ?? tillFeatures;
  const features = useMemo(() => (open.length ? [...FEATURES, ...open] : FEATURES), [open]);
  return { handle: null, industry: shell?.industry, businessName: settings.storeName, timezone: settings.timezone, country: settings.country, modules: ["restaurant"], features };
}
