"use client";

import { useState } from "react";
import { useAppSettings } from "@/providers/app-settings-provider";
import { useLocale, useTranslations } from "next-intl";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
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
import { TaxRateDialog } from "./tax-rate-dialog";
import { formatAmount, formatDay, formatPercent, type TaxRateItem } from "./tax-types";

/**
 * Settings → Tax → Tax rates: every rate with how many groups charge it.
 * Saves straight to the API, apart from the tab's save bar.
 */
export function TaxRatesCard(props: {
  rates: TaxRateItem[];
  loading: boolean;
  /** After a write: reload rates and groups (a group shows its rates' names and percents). */
  onChanged: () => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const bangladesh = useAppSettings().country === "BD";
  const rates = bangladesh ? props.rates.filter((rate) => rate.kind !== "withholding") : props.rates;
  const { confirm } = useConfirmation();
  const [dialog, setDialog] = useState<{ key: number; rate: TaxRateItem | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const remove = async (rate: TaxRateItem) => {
    const confirmed = await confirm({
      title: tSafe("settings.tax.rateDeleteTitle", "Delete tax rate"),
      description:
        rate.groupCount > 0
          ? tSafe(
              "settings.tax.rateDeleteInUse",
              "\"{name}\" is charged by tax groups ({count}). Take it out of those groups first, or switch it off instead.",
              { count: rate.groupCount, name: rate.name },
            )
          : tSafe("settings.tax.rateDeleteConfirm", "Delete \"{name}\"? Sales already made keep the tax they were charged.", {
              name: rate.name,
            }),
      confirmText: tSafe("common.delete", "Delete"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    setBusyId(rate._id);
    try {
      await apiClient.delete(`/api/tax/rates/${rate._id}`);
      toast.success(tSafe("settings.tax.rateDeleted", "Tax rate deleted"));
      await props.onChanged();
    } catch (error) {
      // A 409 says why (a group charges it); show the server's sentence.
      toast.error(describeApiError(error, tSafe("settings.tax.rateDeleteFailed", "The tax rate was not deleted")));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{tSafe("settings.tax.ratesTitle", "Tax rates")}</CardTitle>
        <CardDescription>
          {tSafe(
            "settings.tax.ratesDescription",
            "Each rate is one tax, like VAT 15%. A changed rate applies to new sales only; sales already made keep the rate they were charged.",
          )}
        </CardDescription>
        <CardAction>
          <Button type="button" size="sm" onClick={() => setDialog({ key: Date.now(), rate: null })}>
            <Plus />
            {tSafe("settings.tax.addRate", "Add rate")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {props.loading ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : rates.length === 0 ? (
          <p className="text-muted-foreground rounded-md border border-dashed p-6 text-center text-sm">
            {tSafe("settings.tax.ratesEmpty", "No tax rates yet. Add one, then put it in a tax group.")}
          </p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("settings.tax.columns.rate", "Rate")}</TableHead>
                <TableHead className="text-end">{tSafe("settings.tax.columns.percent", "Percent")}</TableHead>
                <TableHead className="text-end">{tSafe("settings.tax.columns.groups", "In groups")}</TableHead>
                <TableHead>{tSafe("common.status", "Status")}</TableHead>
                <TableHead className="w-24 text-end">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rates.map((rate) => (
                <TableRow key={rate._id}>
                  <TableCell className="min-w-40">
                    <div className="flex flex-col">
                      <span className="flex flex-wrap items-center gap-2 font-medium">
                        {rate.name}
                        {rate.code ? (
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {rate.code}
                          </Badge>
                        ) : null}
                      </span>
                      {rate.kind === "fixed" || rate.kind === "withholding" ? (
                        <span className="text-muted-foreground text-xs">
                          {rate.kind === "fixed"
                            ? tSafe("settings.tax.kindFixedShort", "Per unit")
                            : tSafe("settings.tax.kindWithholdingShort", "Withholding, on supplier payments")}
                        </span>
                      ) : null}
                      {rate.description ? (
                        <span className="text-muted-foreground line-clamp-1 text-xs">{rate.description}</span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="text-end tabular-nums">
                    <span className="block font-medium">
                      {rate.kind === "fixed" ? formatAmount(rate.amount ?? 0, locale) : formatPercent(rate.rate, locale)}
                    </span>
                    {rate.scheduledDay && (typeof rate.scheduledRate === "number" || typeof rate.scheduledAmount === "number") ? (
                      <span className="block text-xs text-sky-700 dark:text-sky-400">
                        {rate.scheduledActive && rate.scheduledUntilDay
                          ? // G20: a temporary rate being charged now.
                            tSafe("settings.tax.scheduledRunningBadge", "{rate} until {day}", {
                              rate: rate.kind === "fixed" ? formatAmount(rate.scheduledAmount ?? 0, locale) : formatPercent(rate.scheduledRate ?? 0, locale),
                              day: formatDay(rate.scheduledUntilDay, locale),
                            })
                          : rate.scheduledUntilDay
                            ? tSafe("settings.tax.scheduledTemporaryBadge", "{rate} from {day} to {until}", {
                                rate: rate.kind === "fixed" ? formatAmount(rate.scheduledAmount ?? 0, locale) : formatPercent(rate.scheduledRate ?? 0, locale),
                                day: formatDay(rate.scheduledDay, locale),
                                until: formatDay(rate.scheduledUntilDay, locale),
                              })
                            : tSafe("settings.tax.scheduledBadge", "{rate} from {day}", {
                                rate: rate.kind === "fixed" ? formatAmount(rate.scheduledAmount ?? 0, locale) : formatPercent(rate.scheduledRate ?? 0, locale),
                                day: formatDay(rate.scheduledDay, locale),
                              })}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{rate.groupCount}</TableCell>
                  <TableCell>
                    <Badge variant={rate.isActive ? "default" : "outline"}>
                      {rate.isActive ? tSafe("settings.tax.active", "Active") : tSafe("settings.tax.inactive", "Inactive")}
                    </Badge>
                    {/* G9: off, but a group still charges it. */}
                    {!rate.isActive && rate.groupCount > 0 ? (
                      <span className="mt-1 block text-xs text-amber-700 dark:text-amber-400">
                        {tSafe("settings.tax.inactiveStillCharged", "Still charged by its groups")}
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-end">
                    <div className="flex justify-end gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={tSafe("settings.tax.editNamed", "Edit {name}", { name: rate.name })}
                        onClick={() => setDialog({ key: Date.now(), rate })}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground hover:text-destructive"
                        disabled={busyId === rate._id}
                        aria-label={tSafe("settings.tax.deleteNamed", "Delete {name}", { name: rate.name })}
                        onClick={() => void remove(rate)}
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
      </CardContent>

      {dialog ? (
        <TaxRateDialog
          key={dialog.key}
          open
          rate={dialog.rate}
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
