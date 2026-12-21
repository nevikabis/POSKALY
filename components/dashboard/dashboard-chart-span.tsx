"use client";

import { useSearchParams } from "next/navigation";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { NativeSelect } from "@/components/ui/native-select";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";

export interface ChartSpanChoice {
  /** The span the chart reads: one of CHART_SPANS, or "page" while it follows the page's period. */
  value: string;
  options: Array<{ value: string; label: string }>;
  label: string;
}

/**
 * The sales overview's period (dashboard v4's "Last 14 days"), held in the
 * URL (`?chart=`) like the page's own; only the chart follows it. Changing
 * it re-renders on the server.
 */
export function DashboardChartSpan({ choice }: { choice: ChartSpanChoice }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return (
    <div>
      <NativeSelect
        aria-label={choice.label}
        value={choice.value}
        className="h-9 w-36 bg-card pe-2.5 ps-3 text-caption"
        icon={<ChevronDown className="size-3.5 text-ink-2" aria-hidden />}
        data-testid="dashboard-chart-span"
        onChange={(event) => {
          const params = new URLSearchParams(searchParams.toString());
          if (event.target.value === "page") params.delete("chart");
          else params.set("chart", event.target.value);
          const query = params.toString();
          router.push(query ? `${pathname}?${query}` : pathname, { scroll: false });
        }}
      >
        {choice.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
