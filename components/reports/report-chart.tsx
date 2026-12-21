"use client";

import { Bars } from "@/components/charts/bars";
import { ChartLegend } from "@/components/charts/chart-frame";
import { CHART_MUTED, chartColor } from "@/components/charts/scale";

/**
 * A report's rows as bars, drawn by the kit's `Bars` (DESIGN 4.11): the first series in the chart colour, the second
 * (a report names at most two) beside it in the comparison grey, named in a legend. The labels arrive formatted; the
 * values are the report's own numbers. The axis and the hover read in the compact figure; the table under the chart
 * holds the exact ones. A series that is all zero (an empty period) draws no axis of made-up steps: with `emptyLabel`
 * it shows an empty frame of the chart's height saying so.
 */
export function ReportChart({
  data,
  series,
  compact,
  emptyLabel,
}: {
  data: Array<{ label: string } & Record<string, number | string>>;
  series: Array<{ key: string; label: string }>;
  formatValue: (value: number) => string;
  compact: (value: number) => string;
  /** What the empty frame says when every value is zero; left out, the chart draws as it is. */
  emptyLabel?: string;
}) {
  const [first, second] = series;
  if (!first) return null;
  const bars = data.map((row) => ({
    label: row.label,
    value: Number(row[first.key]) || 0,
    previous: second ? Number(row[second.key]) || 0 : null,
  }));
  if (emptyLabel && bars.every((bar) => bar.value === 0 && !bar.previous)) {
    return (
      <div className="flex h-64 items-center justify-center rounded-lg bg-subtle px-4 text-center text-small text-ink-2" data-testid="report-chart-empty">
        {emptyLabel}
      </div>
    );
  }
  return (
    <div className="space-y-3" data-testid="report-chart">
      <Bars data={bars} format={compact} height={256} maxLabels={14} label={series.map((entry) => entry.label).join(", ")} />
      {second ? (
        <ChartLegend
          items={[
            { label: first.label, color: chartColor(0) },
            { label: second.label, color: CHART_MUTED },
          ]}
        />
      ) : null}
    </div>
  );
}
