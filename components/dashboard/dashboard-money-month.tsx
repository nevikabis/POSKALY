"use client";

import { useSearchParams } from "next/navigation";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { NativeSelect } from "@/components/ui/native-select";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { cn } from "@/lib/utils";

/**
 * The financial summary's month (dashboard v4): this month so far, or the
 * whole of the one before, held in the URL (`?money=last`) like the branch.
 * Only the month's statement follows it; cash and the bills are as they
 * stand now. Changing it re-renders on the server.
 */
export function DashboardMoneyMonth({ value, words, className }: { value: "this" | "last"; words: { label: string; this: string; last: string }; className?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  return (
    // A secondary pill like the Overview's branch and period controls (DESIGN 4.4).
    <div className={cn("w-40 shrink-0", className)}>
      <NativeSelect
        aria-label={words.label}
        value={value}
        className="border-border-strong bg-card text-small text-ink shadow-e1 h-9 w-full rounded-button ps-3.5 pe-3 font-medium"
        icon={<ChevronDown className="text-ink-3 size-4" aria-hidden />}
        data-testid="dashboard-money-month"
        onChange={(event) => {
          const params = new URLSearchParams(searchParams.toString());
          if (event.target.value === "last") params.set("money", "last");
          else params.delete("money");
          const query = params.toString();
          router.push(query ? `${pathname}?${query}` : pathname, { scroll: false });
        }}
      >
        <option value="this">{words.this}</option>
        <option value="last">{words.last}</option>
      </NativeSelect>
    </div>
  );
}
