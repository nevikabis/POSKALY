"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { convertMeasure } from "@/lib/fashion/size-ratio";
import { Button } from "@/components/ui/button";
import type { SizeChart } from "@/lib/fashion/fashion-view";

/**
 * BT T2 Fashion (D-766): a size chart as the customer reads it, a row per size and a column per measurement, in the chart's
 * unit or the other one (every number converted, one decimal). The till's Size chart and the chart page's preview and print.
 */
export function SizeChartTable({ chart, switchable = true }: { chart: Pick<SizeChart, "name" | "unit" | "measurements" | "rows" | "note">; switchable?: boolean }) {
  const t = useTranslations("fashion.chart");
  const [unit, setUnit] = useState<"cm" | "in">(chart.unit);
  return (
    <div className="space-y-2" data-size-chart="">
      {switchable ? (
        <div className="inline-flex rounded-md border border-line p-0.5 print:hidden" role="group" aria-label={t("unit")}>
          {(["cm", "in"] as const).map((each) => (
            <Button key={each} type="button" size="sm" variant={unit === each ? "secondary" : "ghost"} aria-pressed={unit === each} onClick={() => setUnit(each)}>
              {t(`units.${each}`)}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm" aria-label={chart.name}>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="px-2 py-1.5 text-start font-semibold">
                {t("size")}
              </th>
              {chart.measurements.map((measure) => (
                <th key={measure} scope="col" className="px-2 py-1.5 text-end font-semibold">
                  {measure} <span className="font-normal text-muted-foreground">({t(`units.${unit}`)})</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {chart.rows.map((row) => (
              <tr key={row.size} className="border-b border-line last:border-0">
                <th scope="row" className="px-2 py-1.5 text-start font-medium">
                  {row.size}
                </th>
                {chart.measurements.map((measure, index) => {
                  const value = row.values[index];
                  return (
                    <td key={measure} className="px-2 py-1.5 text-end tabular-nums">
                      {value ? convertMeasure(value, chart.unit, unit) : "—"}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {chart.note ? <p className="text-xs text-muted-foreground">{chart.note}</p> : null}
    </div>
  );
}
