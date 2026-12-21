import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { QueueConsole } from "@/components/queue/queue-console";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export const metadata: Metadata = { title: "Queue", robots: { index: false, follow: false } };

/** CG3 W4-T8 (OPS-D6): the counter console (`queue.operate`; the plan feature `queue_tickets` gates the routes it calls). */
export default async function QueuePage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("queue.tickets");
  await requirePermission(locale, "queue.operate");
  return <QueueConsole />;
}
