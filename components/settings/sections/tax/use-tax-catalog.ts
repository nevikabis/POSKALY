"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { TaxGroupItem, TaxRateItem } from "./tax-types";

/**
 * The Tax tab's rates and groups, read together: a group shows its rates'
 * names and percents and a rate how many groups charge it, so a write to
 * either reloads both. Seeded by the page; a failed seed (null) loads here.
 */
export function useTaxCatalog(initialRates: TaxRateItem[] | null, initialGroups: TaxGroupItem[] | null) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [rates, setRates] = useState<TaxRateItem[]>(initialRates ?? []);
  const [groups, setGroups] = useState<TaxGroupItem[]>(initialGroups ?? []);
  const [loading, setLoading] = useState(initialRates === null || initialGroups === null);

  const refresh = useCallback(async () => {
    try {
      const [rateList, groupList] = await Promise.all([
        apiClient.get<{ rates: TaxRateItem[] }>("/api/tax/rates"),
        apiClient.get<{ groups: TaxGroupItem[] }>("/api/tax/groups"),
      ]);
      setRates(rateList.rates);
      setGroups(groupList.groups);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("settings.tax.loadFailed", "Tax rates and groups could not be loaded")));
    } finally {
      setLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    // The page's rows are read once; later changes come from this tab.
    if (initialRates !== null && initialGroups !== null) return;
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { rates, groups, loading, refresh };
}
