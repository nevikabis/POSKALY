import { setRequestLocale } from "next-intl/server";
import { JournalsDataTable } from "@/components/accounting/journals-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { parsePageQuery } from "@/lib/api/validate";
import { accountingViewerOf, canPostJournals } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { JournalListQuerySchema } from "@/lib/accounting/accounting-schemas";
import { listJournals } from "@/lib/accounting/journal-read";
import { HR_JOURNAL_SOURCE_KINDS } from "@/lib/accounting/journal-sources";
import { hrOn } from "@/lib/hr/hr-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Accounting → Journals: every journal in the viewer's branches, newest first. */
export default async function JournalsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  const query = parsePageQuery(await searchParams, JournalListQuerySchema);
  const now = new Date();
  const [list, locations, hr] = await Promise.all([listJournals(query, viewer, now), visibleBranches(viewer.scope), hrOn()]);
  return (
    <JournalsDataTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      locations={locations}
      canPost={canPostJournals(viewer)}
      now={now.toISOString()}
      hiddenSources={hr ? undefined : HR_JOURNAL_SOURCE_KINDS}
    />
  );
}
