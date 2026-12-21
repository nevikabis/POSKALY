import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { QueueSettings } from "@/components/queue/queue-settings";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export const metadata: Metadata = { title: "Queue settings", robots: { index: false, follow: false } };

/** CG3 W4-T8 (OPS-D4): Settings › Queue (`queue.manage`). */
export default async function QueueSettingsPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("queue.tickets");
  await requirePermission(locale, "queue.manage");
  return <QueueSettings />;
}
