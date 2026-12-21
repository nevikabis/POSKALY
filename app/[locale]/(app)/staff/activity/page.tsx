import { setRequestLocale } from "next-intl/server";
import { ActivityLogListView } from "@/components/activity-log/activity-log-list-view";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * Staff → Activity log: who did what, to which record, and when — the whole
 * business's log, for whoever holds `activity.view`. The page asks for the key
 * before it reads anything.
 */
export default async function ActivityLogPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requirePermission(locale, "activity.view");
  const search = await searchParams;

  return <ActivityLogListView searchParams={search} />;
}
