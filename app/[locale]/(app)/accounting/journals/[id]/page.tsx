import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { JournalDetailView } from "@/components/accounting/journal-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { accountingViewerOf, canPostJournals } from "@/lib/accounting/accounting-actor";
import { listJournalAttachments } from "@/lib/accounting/journal-attachments";
import { getJournal } from "@/lib/accounting/journal-read";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One journal, with the files kept with it. A journal with no line at the viewer's branches is a 404. */
export default async function JournalPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  const [journal, attachments] = await Promise.all([getJournal(id, viewer), listJournalAttachments(id, viewer)]).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  return <JournalDetailView journal={journal} attachments={attachments} canPost={canPostJournals(viewer)} />;
}
