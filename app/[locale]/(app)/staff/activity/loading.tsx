import { ActivityLogListSkeleton } from "@/components/activity-log/activity-log-list-skeleton";

/** The activity log while it loads: the same frame as the list's own fallback. */
export default function Loading() {
  return <ActivityLogListSkeleton />;
}
