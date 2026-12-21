"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { getMarginReport, type MarginGroup, type MarginRow } from "./digital-client";
import { DigitalTabs, ErrorView, LoadingRows, PAGE_CLASS } from "./parts";
import { num, useLoad } from "./use-load";

/** The first and the last day of the month `day` is in (pure): the report's default period. */
export function monthOf(day: string): { fromDay: string; toDay: string } {
  const [year, month] = day.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const mm = String(month).padStart(2, "0");
  return { fromDay: `${year}-${mm}-01`, toDay: `${year}-${mm}-${String(last).padStart(2, "0")}` };
}

/** "18.5%", or "—" when nothing could be costed (pure). */
export function percentText(value: string | null): string {
  return value === null ? "—" : `${num(value).toFixed(1)}%`;
}

/**
 * BT T4 Digital Goods (D-762): Products → Digital goods → Margin (`digital.manage`). For a period, every code delivered on a sale,
 * by product, by batch or by supplier: revenue, the known cost, the margin and its share, and the units from a batch with no cost
 * counted apart ("unknown", never 0). A replacement code is a cost with no revenue, shown in its own column.
 */
export function MarginPage() {
  const tSafe = useFallbackTranslator(useTranslations());
  const fp = useCurrencyFormatter();
  const [period, setPeriod] = useState(() => monthOf(new Date().toISOString().slice(0, 10)));
  const [by, setBy] = useState<MarginGroup>("product");
  const [report, reload] = useLoad(() => getMarginReport({ ...period, by }), [period.fromDay, period.toDay, by], tSafe("cg3Dg.errorTitle", "Could not load this"));
  const money = (value: string) => fp(num(value));
  const groupWord: Record<MarginGroup, string> = { product: tSafe("btDg.margin.byProduct", "Product"), batch: tSafe("btDg.margin.byBatch", "Batch"), supplier: tSafe("btDg.margin.bySupplier", "Supplier") };

  const row = (entry: MarginRow, total = false) => (
    <tr key={entry.key} className={total ? "border-t-2 border-border font-medium" : "border-t border-border"} data-testid={total ? "margin-total" : "margin-row"}>
      <td className="px-3 py-2">{total ? tSafe("btDg.margin.total", "Total") : entry.label}</td>
      <td className="px-3 py-2 text-end tabular-nums">{entry.units}</td>
      <td className="px-3 py-2 text-end tabular-nums">{entry.replacements}</td>
      <td className="px-3 py-2 text-end tabular-nums">{money(entry.revenue)}</td>
      <td className="px-3 py-2 text-end tabular-nums">{money(entry.knownCost)}</td>
      <td className="px-3 py-2 text-end tabular-nums">{money(entry.margin)}</td>
      <td className="px-3 py-2 text-end tabular-nums">{percentText(entry.marginPercent)}</td>
      <td className="px-3 py-2 text-end tabular-nums">{entry.unknownCostUnits > 0 ? <Badge variant="outline">{entry.unknownCostUnits}</Badge> : "0"}</td>
    </tr>
  );

  return (
    <div className={PAGE_CLASS} data-testid="digital-margin-page">
      <PageHeader title={tSafe("cg3Dg.title", "Digital goods")} description={tSafe("cg3Dg.description", "Codes, downloads and top-ups delivered after a sale.")} />
      <DigitalTabs active="margin" />
      <Card>
        <CardHeader>
          <CardTitle>{tSafe("btDg.margin.title", "Digital margin")}</CardTitle>
          <CardDescription>{tSafe("btDg.margin.help", "What the codes sold brought in, what they cost and what is left. Codes from a batch with no cost are counted apart, never as free.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="margin-from">{tSafe("btDg.margin.from", "From")}</Label>
              <Input id="margin-from" type="date" value={period.fromDay} onChange={(event) => event.target.value && setPeriod((old) => ({ ...old, fromDay: event.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="margin-to">{tSafe("btDg.margin.to", "To")}</Label>
              <Input id="margin-to" type="date" value={period.toDay} onChange={(event) => event.target.value && setPeriod((old) => ({ ...old, toDay: event.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="margin-by">{tSafe("btDg.margin.by", "Group by")}</Label>
              <NativeSelect id="margin-by" value={by} onChange={(event) => setBy(event.target.value as MarginGroup)}>
                {(Object.keys(groupWord) as MarginGroup[]).map((key) => (
                  <option key={key} value={key}>
                    {groupWord[key]}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>

          {report.state === "loading" ? (
            <LoadingRows />
          ) : report.state === "error" ? (
            <ErrorView message={report.message} onRetry={reload} />
          ) : report.data.rows.length === 0 ? (
            <EmptyState kind="empty" title={tSafe("btDg.margin.empty", "No codes were sold in this period")} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-body">
                <thead className="text-small text-ink-2">
                  <tr>
                    <th className="px-3 py-2 text-start font-medium">{groupWord[by]}</th>
                    <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.margin.units", "Units")}</th>
                    <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.margin.replacements", "Replacements")}</th>
                    <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.margin.revenue", "Revenue")}</th>
                    <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.margin.knownCost", "Known cost")}</th>
                    <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.margin.margin", "Margin")}</th>
                    <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.margin.percent", "Margin %")}</th>
                    <th className="px-3 py-2 text-end font-medium">{tSafe("btDg.margin.unknown", "Cost unknown")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.data.rows.map((entry) => row(entry))}
                  {row(report.data.totals, true)}
                </tbody>
              </table>
              {report.data.truncated ? <p className="mt-2 text-caption text-ink-3">{tSafe("btDg.margin.truncated", "The period has more codes than one report reads: choose a shorter period.")}</p> : null}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
