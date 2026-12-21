import { Skeleton } from "@/components/ui/skeleton";
import { TopProductsLoading } from "@/components/dashboard/dashboard-sections";
import { SummaryCardLoading } from "@/components/dashboard/finance-widgets";
import { SalesOverviewLoading } from "@/components/dashboard/overview-v3";
import { PANEL, WidgetSkeleton } from "@/components/dashboard/widget-frame";
import { cn } from "@/lib/utils";

/**
 * The dashboard before its session is read, drawn as the overview lays out
 * (dashboard v4): the greeting beside the store's state and the filters,
 * the sales overview, the branches beside the busy
 * hours, the products row, the financial summary and the latest
 * transactions.
 */
export default function DashboardLoading() {
  return (
    <div className="space-y-6 pb-8 lg:space-y-8" aria-busy="true">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-2">
          <Skeleton className="h-8 w-64 max-w-full" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Skeleton className="h-9 w-full rounded-full sm:w-32" />
          <Skeleton className="h-9 w-full sm:w-52" />
          <Skeleton className="h-9 w-full sm:w-52" />
        </div>
      </div>
      <div className="space-y-6">
        <SalesOverviewLoading />
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,740fr)_minmax(0,568fr)]">
        <WidgetSkeleton rows={4} />
        <WidgetSkeleton rows={5} />
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-[minmax(0,456fr)_minmax(0,376fr)_minmax(0,456fr)]">
        <TopProductsLoading />
        <WidgetSkeleton rows={5} />
        <WidgetSkeleton rows={5} />
      </div>
      <div className={cn(PANEL, "flex flex-col gap-4 py-5")}>
        <div className="flex min-h-11 items-center gap-3 px-5">
          <Skeleton className="rounded-tile size-8 shrink-0" />
          <Skeleton className="h-4 w-40" />
          <Skeleton className="ms-auto h-9 w-40 rounded-full" />
        </div>
        <div className="grid grid-cols-1 gap-4 px-5 lg:grid-cols-2 xl:grid-cols-3">
          <SummaryCardLoading rows={2} />
          <SummaryCardLoading rows={3} />
          <SummaryCardLoading rows={3} />
        </div>
      </div>
      <WidgetSkeleton rows={5} />
    </div>
  );
}
