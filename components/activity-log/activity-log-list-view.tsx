import { Suspense } from "react";
import { ActivityLogListSkeleton } from "@/components/activity-log/activity-log-list-skeleton";
import { ActivityLogDataTable } from "@/components/activity-log/activity-log-data-table";
import { parsePageQuery } from "@/lib/api/validate";
import {
  fetchActivityLogClock,
  fetchActivityLogList,
  fetchActivityLogPeople,
} from "@/lib/activity-log/list";
import { pageSizeFromParams } from "@/lib/activity-log/page-size";
import { ActivityLogQuerySchema } from "@/lib/activity-log/query";

type SearchParams = { [key: string]: string | string[] | undefined };

/**
 * The Activity Log's list route.
 *
 * The query string is the whole state of the screen: the table navigates instead
 * of fetching, which re-runs this with the new params. The page does not await
 * it, so the shell reaches the browser as soon as the access check clears and the
 * rows stream in. The boundary is deliberately unkeyed: a keyed one would
 * unmount the table, and its open detail sheet, on every filter change.
 */
export function ActivityLogListView({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<ActivityLogListSkeleton />}>
      <ActivityLogTable searchParams={searchParams} />
    </Suspense>
  );
}

export async function ActivityLogTable({ searchParams }: { searchParams: SearchParams }) {
  const parsed = parsePageQuery(searchParams, ActivityLogQuerySchema);
  const query = { ...parsed, limit: pageSizeFromParams(searchParams) };
  const now = new Date();
  const clock = await fetchActivityLogClock(now);

  const [list, people] = await Promise.all([
    fetchActivityLogList(query, now, clock.timeZone),
    fetchActivityLogPeople(),
  ]);

  return (
    <ActivityLogDataTable
      data={list.items}
      pagination={{
        page: list.page,
        limit: list.limit,
        total: list.total,
        totalPages: list.totalPages,
      }}
      people={people}
      now={now.toISOString()}
      today={clock.today}
      timeZone={clock.timeZone}
    />
  );
}
