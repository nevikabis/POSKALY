import type { Metadata } from "next";
import { setRequestLocale } from "next-intl/server";
import { requireFeature } from "@/lib/port-shims/page-feature";
import { requirePermission } from "@/lib/access/page-guard";
import { QueueBoardScreen } from "@/components/queue/queue-board-screen";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[] }>;
}

export const metadata: Metadata = { title: "Queue board", robots: { index: false, follow: false } };

/**
 * CG3 W4-T8 (OPS-D7): the queue board. BT port: `/queue/board?branch=`, opened on the TV by a signed-in staff member
 * (`queue.operate`); posmic's was a paired display device.
 */
export default async function QueueBoardPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("services");
  await requirePermission(locale, "queue.operate");
  const { branch } = await searchParams;
  const branchId = typeof branch === "string" && /^[0-9a-f]{24}$/i.test(branch) ? branch.toLowerCase() : null;
  return <QueueBoardScreen branchId={branchId} />;
}
