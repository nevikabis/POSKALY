"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Star } from "@/components/icons/i/star";
import { Trash2 } from "@/components/icons/i/trash-2";
import { TableFrame } from "@/components/common/table-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { TaxGroupDialog } from "./tax-group-dialog";
import { formatAmount, formatPercent, type TaxGroupItem, type TaxRateItem } from "./tax-types";
import { useTreatmentLabels } from "./treatment-labels";

/**
 * Settings → Tax → Tax groups: what products and categories are taxed at —
 * each group's rates in order (compound ones marked), its total, and what
 * uses it. Saves straight to the API, apart from the tab's save bar.
 */
export function TaxGroupsCard(props: {
  groups: TaxGroupItem[];
  rates: TaxRateItem[];
  loading: boolean;
  /** The saved default group, badged in the list. */
  defaultGroupId: string | null;
  /** After a write: reload groups and rates (a rate shows how many groups charge it). */
  onChanged: () => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const treatments = useTreatmentLabels();
  const { confirm } = useConfirmation();
  const [dialog, setDialog] = useState<{ key: number; group: TaxGroupItem | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const remove = async (group: TaxGroupItem) => {
    const confirmed = await confirm({
      title: tSafe("settings.tax.groupDeleteTitle", "Delete tax group"),
      description: tSafe(
        "settings.tax.groupDeleteConfirm",
        "Delete \"{name}\"? A group that is the default, or that products, categories or a branch use, cannot be deleted. Sales already made keep the tax they were charged.",
        { name: group.name },
      ),
      confirmText: tSafe("common.delete", "Delete"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    setBusyId(group._id);
    try {
      await apiClient.delete(`/api/tax/groups/${group._id}`);
      toast.success(tSafe("settings.tax.groupDeleted", "Tax group deleted"));
      await props.onChanged();
    } catch (error) {
      // A 409 says what still uses it (the default, products, categories, a branch).
      toast.error(describeApiError(error, tSafe("settings.tax.groupDeleteFailed", "The tax group was not deleted")));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{tSafe("settings.tax.groupsTitle", "Tax groups")}</CardTitle>
        <CardDescription>
          {tSafe(
            "settings.tax.groupsDescription",
            "A product or category is taxed at a group: one or more rates charged together. A compound rate is charged on the price plus the taxes before it.",
          )}
        </CardDescription>
        <CardAction>
          <Button type="button" size="sm" onClick={() => setDialog({ key: Date.now(), group: null })}>
            <Plus />
            {tSafe("settings.tax.addGroup", "Add group")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {props.loading ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : props.groups.length === 0 ? (
          <p className="text-muted-foreground rounded-md border border-dashed p-6 text-center text-sm">
            {tSafe("settings.tax.groupsEmpty", "No tax groups yet. Until there is one, everything sells tax-free.")}
          </p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("settings.tax.columns.group", "Group")}</TableHead>
                <TableHead>{tSafe("settings.tax.columns.rates", "Rates")}</TableHead>
                <TableHead className="text-end">{tSafe("settings.tax.columns.total", "Total")}</TableHead>
                <TableHead>{tSafe("settings.tax.columns.usedBy", "Used by")}</TableHead>
                <TableHead>{tSafe("common.status", "Status")}</TableHead>
                <TableHead className="w-24 text-end">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {props.groups.map((group) => {
                const isDefault = props.defaultGroupId === group._id;
                return (
                  <TableRow key={group._id}>
                    <TableCell className="min-w-40">
                      <div className="flex flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2 font-medium">
                          {group.name}
                          {group.code ? (
                            <Badge variant="outline" className="font-mono text-[10px]">
                              {group.code}
                            </Badge>
                          ) : null}
                          {isDefault ? (
                            <Badge variant="secondary" className="gap-1">
                              <Star className="fill-current" />
                              {tSafe("settings.tax.defaultBadge", "Default")}
                            </Badge>
                          ) : null}
                        </span>
                        {group.treatment && group.treatment !== "standard" ? (
                          <span className="text-muted-foreground text-xs">{treatments.label(group.treatment)}</span>
                        ) : null}
                        {group.description ? (
                          <span className="text-muted-foreground line-clamp-1 text-xs">{group.description}</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="min-w-48">
                      {group.components.length === 0 ? (
                        <span className="text-muted-foreground text-sm">{tSafe("settings.tax.taxFree", "Tax-free")}</span>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {group.components.map((component, index) => (
                            <span
                              key={component.rateId}
                              className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-medium"
                            >
                              {component.name || tSafe("settings.tax.missingRate", "Removed rate")}
                              <span className="text-muted-foreground tabular-nums">
                                {component.kind === "fixed"
                                  ? tSafe("settings.tax.perUnitValue", "{amount} per unit", { amount: formatAmount(component.amount ?? 0, locale) })
                                  : formatPercent(component.rate, locale)}
                              </span>
                              {/* G9: a rate switched off that this group still charges. */}
                              {component.isActive === false ? (
                                <Badge variant="outline" className="border-amber-500/60 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-400">
                                  {tSafe("settings.tax.inactive", "Inactive")}
                                </Badge>
                              ) : null}
                              {index > 0 && component.compound ? (
                                <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                  {tSafe("settings.tax.compoundBadge", "compound")}
                                </Badge>
                              ) : null}
                            </span>
                          ))}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-end font-semibold tabular-nums">
                      {formatPercent(group.effectiveRate, locale)}
                      {group.fixedPerUnit ? (
                        <span className="block text-xs font-normal text-muted-foreground">
                          {tSafe("settings.tax.plusPerUnit", "+ {amount} per unit", { amount: formatAmount(group.fixedPerUnit, locale) })}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-muted-foreground min-w-32 text-xs">
                      <div>{tSafe("settings.tax.usedByProducts", "Products: {count}", { count: group.productCount })}</div>
                      <div>{tSafe("settings.tax.usedByCategories", "Categories: {count}", { count: group.categoryCount })}</div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={group.isActive ? "default" : "outline"}>
                        {group.isActive ? tSafe("settings.tax.active", "Active") : tSafe("settings.tax.inactive", "Inactive")}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-end">
                      <div className="flex justify-end gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={tSafe("settings.tax.editNamed", "Edit {name}", { name: group.name })}
                          onClick={() => setDialog({ key: Date.now(), group })}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          className="text-muted-foreground hover:text-destructive"
                          disabled={busyId === group._id}
                          aria-label={tSafe("settings.tax.deleteNamed", "Delete {name}", { name: group.name })}
                          onClick={() => void remove(group)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </TableFrame>
        )}
      </CardContent>

      {dialog ? (
        <TaxGroupDialog
          key={dialog.key}
          open
          group={dialog.group}
          rates={props.rates}
          onOpenChange={(open) => {
            if (!open) setDialog(null);
          }}
          onSaved={() => {
            setDialog(null);
            void props.onChanged();
          }}
        />
      ) : null}
    </Card>
  );
}
