"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { formatPercent, type TaxGroupItem } from "./tax-types";

export interface TaxBranchSummary {
  _id: string;
  name: string;
  defaultTaxGroupId: string | null;
  overrideCount: number;
}

interface OverrideRow {
  key: string;
  fromGroupId: string;
  /** Null: tax-free at this branch. */
  toGroupId: string | null;
}

/** The Select's stand-in for "tax-free here" (an item value cannot be empty). */
const TAX_FREE = "__tax_free__";

let keyCounter = 0;
const nextKey = () => `bo-${(keyCounter += 1)}`;

/**
 * Settings → Tax → Branch tax overrides (G14): at one branch, a group is
 * charged as another group, or not at all — a state that does not tax food,
 * a free zone. Optional: a branch with none charges every product as
 * everywhere else. Saves straight to `/api/tax/branch-overrides/{branch}`,
 * the whole list at once.
 */
export function TaxBranchOverridesCard(props: { groups: TaxGroupItem[]; initialBranches: TaxBranchSummary[] | null }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [branches, setBranches] = useState<TaxBranchSummary[]>(props.initialBranches ?? []);
  const [branchId, setBranchId] = useState<string>("");
  const [rows, setRows] = useState<OverrideRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const groupLabel = (group: TaxGroupItem) => `${group.name} · ${formatPercent(group.effectiveRate, locale)}`;
  const groupById = useMemo(() => new Map(props.groups.map((group) => [group._id, group])), [props.groups]);

  const loadBranches = async () => {
    try {
      const data = await apiClient.get<{ branches: TaxBranchSummary[] }>("/api/tax/branch-overrides");
      setBranches(data.branches);
    } catch {
      // The list keeps what it had.
    }
  };

  useEffect(() => {
    if (props.initialBranches !== null) return;
    const timer = window.setTimeout(() => void loadBranches(), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openBranch = async (id: string) => {
    setBranchId(id);
    setRows(null);
    if (!id) return;
    setLoading(true);
    try {
      const data = await apiClient.get<{ overrides: Array<{ fromGroupId: string; toGroupId: string | null }> }>(`/api/tax/branch-overrides/${id}`);
      setRows(data.overrides.map((row) => ({ key: nextKey(), ...row })));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("settings.tax.overridesLoadFailed", "The branch's overrides could not be loaded")));
    } finally {
      setLoading(false);
    }
  };

  const used = new Set((rows ?? []).map((row) => row.fromGroupId));
  const free = props.groups.filter((group) => !used.has(group._id));

  const save = async () => {
    if (!branchId || !rows) return;
    setSaving(true);
    try {
      await apiClient.put(`/api/tax/branch-overrides/${branchId}`, {
        overrides: rows.map((row) => ({ fromGroupId: row.fromGroupId, toGroupId: row.toGroupId })),
      });
      toast.success(tSafe("settings.tax.overridesSaved", "Branch tax overrides saved"));
      await loadBranches();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("settings.tax.overridesSaveFailed", "The branch's overrides were not saved")));
    } finally {
      setSaving(false);
    }
  };

  const branch = branches.find((entry) => entry._id === branchId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{tSafe("settings.tax.overridesTitle", "Branch tax overrides")}</CardTitle>
        <CardDescription>
          {tSafe(
            "settings.tax.overridesDescription",
            "Optional. When a branch is taxed differently — another state or province, a free zone — charge a group there as another group, or tax-free. Branches without overrides charge as everywhere else.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {branches.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("settings.tax.overridesNoBranches", "No active branches.")}</p>
        ) : (
          <Select value={branchId} onValueChange={(id) => void openBranch(id)}>
            <SelectTrigger className="w-full sm:w-80" aria-label={tSafe("settings.tax.overridesBranch", "Branch")}>
              <SelectValue placeholder={tSafe("settings.tax.overridesPickBranch", "Pick a branch")} />
            </SelectTrigger>
            <SelectContent>
              {branches.map((entry) => (
                <SelectItem key={entry._id} value={entry._id}>
                  {entry.overrideCount > 0
                    ? tSafe("settings.tax.overridesBranchCount", "{name} ({count})", { name: entry.name, count: entry.overrideCount })
                    : entry.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {loading ? (
          <p className="text-muted-foreground flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin" />
            {tSafe("common.loading", "Loading…")}
          </p>
        ) : branch && rows ? (
          <div className="space-y-3">
            {rows.length === 0 ? (
              <p className="text-muted-foreground rounded-lg border border-dashed p-4 text-center text-sm">
                {tSafe("settings.tax.overridesNone", "{branch} charges every group as everywhere else.", { branch: branch.name })}
              </p>
            ) : (
              <ul className="space-y-2">
                {rows.map((row) => {
                  const fromChoices = props.groups.filter((group) => group._id === row.fromGroupId || !used.has(group._id));
                  return (
                    <li key={row.key} className="flex flex-wrap items-center gap-2 rounded-xl border p-3">
                      <Select
                        value={row.fromGroupId}
                        onValueChange={(fromGroupId) => setRows(rows.map((entry) => (entry.key === row.key ? { ...entry, fromGroupId } : entry)))}
                      >
                        <SelectTrigger className="h-9 min-w-0 flex-1" aria-label={tSafe("settings.tax.overridesFrom", "Group")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {fromChoices.map((group) => (
                            <SelectItem key={group._id} value={group._id}>
                              {groupLabel(group)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <ArrowRight aria-hidden className="text-muted-foreground size-4 shrink-0" />
                      <Select
                        value={row.toGroupId ?? TAX_FREE}
                        onValueChange={(value) =>
                          setRows(rows.map((entry) => (entry.key === row.key ? { ...entry, toGroupId: value === TAX_FREE ? null : value } : entry)))
                        }
                      >
                        <SelectTrigger className="h-9 min-w-0 flex-1" aria-label={tSafe("settings.tax.overridesTo", "Charged here as")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={TAX_FREE}>{tSafe("settings.tax.overridesTaxFree", "Tax-free at this branch")}</SelectItem>
                          {props.groups
                            .filter((group) => group._id !== row.fromGroupId && (group.isActive || group._id === row.toGroupId))
                            .map((group) => (
                              <SelectItem key={group._id} value={group._id}>
                                {groupLabel(group)}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground hover:text-destructive"
                        aria-label={tSafe("settings.tax.overridesRemove", "Remove override")}
                        onClick={() => setRows(rows.filter((entry) => entry.key !== row.key))}
                      >
                        <X />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={free.length === 0}
                onClick={() => setRows([...rows, { key: nextKey(), fromGroupId: free[0]!._id, toGroupId: null }])}
              >
                <Plus />
                {tSafe("settings.tax.overridesAdd", "Add override")}
              </Button>
              <Button type="button" size="sm" disabled={saving} onClick={() => void save()}>
                {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                {tSafe("settings.tax.overridesSave", "Save overrides for {branch}", { branch: branch.name })}
              </Button>
            </div>
            {branch.defaultTaxGroupId && groupById.get(branch.defaultTaxGroupId) ? (
              <p className="text-muted-foreground text-xs">
                {tSafe("settings.tax.overridesBranchDefault", "This branch's default group is {group} (Settings → Branches); overrides apply to it too.", {
                  group: groupById.get(branch.defaultTaxGroupId)!.name,
                })}
              </p>
            ) : null}
            <p className="text-muted-foreground text-xs">
              {tSafe("settings.tax.overridesNewSalesOnly", "New sales at the branch charge the override; sales already made keep what they were charged.")}
            </p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
