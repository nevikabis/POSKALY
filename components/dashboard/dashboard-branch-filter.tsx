"use client";

import { useSearchParams } from "next/navigation";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { Store } from "@/components/icons/i/store";
import { NativeSelect } from "@/components/ui/native-select";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { useReportText } from "@/components/reports/use-report-text";

/** The dashboard's one filter: a branch, held in the URL (`?location=`). Changing it re-renders on the server. */
export function DashboardBranchFilter({ locations, value }: { locations: Array<{ _id: string; name: string }>; value: string }) {
  const { t } = useReportText();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return (
    // A secondary pill like the period control beside it (DESIGN 4.4): the shop icon at the start, the caret at the end.
    <div className="relative w-full sm:w-52">
      <Store className="text-ink-3 pointer-events-none absolute start-3 top-1/2 z-10 size-4 -translate-y-1/2" aria-hidden />
      <NativeSelect
        aria-label={t("dashboard.branch")}
        value={value}
        className="border-border-strong bg-card text-small text-ink shadow-e1 h-9 w-full rounded-button ps-9 pe-3 font-medium"
        icon={<ChevronDown className="text-ink-3 size-4" aria-hidden />}
        data-testid="dashboard-branch"
        onChange={(event) => {
          const params = new URLSearchParams(searchParams.toString());
          if (event.target.value) params.set("location", event.target.value);
          else params.delete("location");
          const query = params.toString();
          router.push(query ? `${pathname}?${query}` : pathname);
        }}
      >
        <option value="">{t("dashboard.allBranches")}</option>
        {locations.map((location) => (
          <option key={location._id} value={location._id}>
            {location.name}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}
