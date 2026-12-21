"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Users } from "@/components/icons/i/users";
import { useLocale, useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { toast } from "@/components/ui/toast-notification";
import type { StaffingHour, StaffingWeek } from "@/lib/hr/staffing";
import { cn } from "@/lib/utils";
import { useDayFormat } from "./roster-ui";

/**
 * Above the roster: people needed against people on, hour by hour
 * (docs/HRM2_PLAN.md §4.17, Q25). Each cell reads "on / needed", red when
 * fewer are on than needed. The averages behind it (sales and bills of the
 * same weekday in past weeks) show on hover only with `sales.view`, which
 * the server decides. A suggestion: it never makes a shift.
 */
export function RosterStaffingRow({ locationId, weekStart }: { locationId: string; weekStart: string }): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { weekday, dayMonth } = useDayFormat();
  const [data, setData] = useState<StaffingWeek | null>(null);

  useEffect(() => {
    let live = true;
    apiClient
      .get<StaffingWeek>("/api/hr/staffing", { query: { locationId, week: weekStart } })
      .then((answer) => live && setData(answer))
      .catch((error) => toast.error(describeApiError(error, tSafe("hr.staffing.loadFailed", "The people needed could not be worked out"))));
    return () => {
      live = false;
    };
  }, [locationId, weekStart, tSafe]);

  if (!data) return null;
  const money = new Intl.NumberFormat(`${locale}-u-nu-latn`, { style: "currency", currency: data.currency, maximumFractionDigits: 0 });
  const hours = Array.from({ length: data.toHour - data.fromHour + 1 }, (_, index) => data.fromHour + index);
  const title = (hour: StaffingHour) =>
    data.showSales && hour.sales !== undefined
      ? tSafe("hr.staffing.hint", "Usually {sales} in {bills} bills", { sales: money.format(hour.sales), bills: hour.bills ?? 0 })
      : undefined;
  const short = data.days.reduce((count, day) => count + day.hours.filter((hour) => hour.on < hour.needed).length, 0);

  return (
    <section className="space-y-2 rounded-md border p-3" data-testid="roster-staffing">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Users className="h-4 w-4" />
        <span className="font-semibold">{tSafe("hr.staffing.title", "People needed")}</span>
        <span className="text-muted-foreground text-xs">
          {tSafe("hr.staffing.basis", "On the roster / needed, from the same day of the last {weeks} weeks' sales, holidays left out. Times on the branch's clock.", { weeks: data.weeks })}
        </span>
        {short > 0 ? (
          <span className="ms-auto text-xs font-medium text-status-danger-ink">{tSafe("hr.staffing.short", "{count, plural, one {# hour short} other {# hours short}}", { count: short })}</span>
        ) : null}
      </div>
      {!data.ratesSet ? (
        <p className="text-muted-foreground text-xs">{tSafe("hr.staffing.noRates", "No sales or bills per person is set in Settings → HR, so only the minimum is shown for the hours you are open.")}</p>
      ) : null}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs tabular-nums">
          <thead>
            <tr>
              <th className="w-28 px-1 py-1 text-start font-medium" />
              {hours.map((hour) => (
                <th key={hour} className="px-1 py-1 text-center font-medium">
                  {String(hour).padStart(2, "0")}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.days.map((day) => (
              <tr key={day.day} className="border-t">
                <td className="px-1 py-1 whitespace-nowrap">
                  {`${weekday(day.day)} ${dayMonth(day.day)}`}
                  {day.holiday ? <span className="ms-1 text-status-warning-ink" title={day.holiday}>★</span> : null}
                  {day.counted === 0 ? <span className="text-muted-foreground ms-1" title={tSafe("hr.staffing.noHistory", "No past sales to go by yet")}>·</span> : null}
                </td>
                {day.hours.map((hour) => {
                  const shortHere = hour.on < hour.needed;
                  return (
                    <td
                      key={hour.hour}
                      title={title(hour)}
                      className={cn(
                        "px-1 py-1 text-center",
                        shortHere && "bg-status-danger-soft font-semibold text-status-danger-ink",
                        !shortHere && hour.needed > 0 && "text-status-success-ink",
                        hour.needed === 0 && hour.on === 0 && "text-muted-foreground",
                      )}
                      data-testid={shortHere ? "staffing-short" : undefined}
                    >
                      {hour.needed === 0 && hour.on === 0 ? "·" : `${hour.on}/${hour.needed}`}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
