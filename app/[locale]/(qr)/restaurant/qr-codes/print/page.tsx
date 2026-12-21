import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { QrCodesSheet } from "@/components/restaurant/qr/qr-codes-sheet";
import { requirePermission } from "@/lib/access/page-guard";
import { qrCardContext } from "@/lib/restaurant/qr-card";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";
import { restaurantOn } from "@/lib/restaurant/restaurant-switch";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[]; floor?: string; table?: string }>;
}

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * rst-t6 (posmic restaurant/qr-codes/print): the QR cards alone, outside the app's frame, and the print dialog opens by
 * itself. Signed in (`restaurant.manage`), the restaurant on.
 */
export default async function QrCodesPrintPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "restaurant.manage");
  if (!(await restaurantOn())) notFound();
  const query = await searchParams;
  const [{ branches, branch }, context] = await Promise.all([restaurantBranches(session.user, query.branch), qrCardContext()]);
  return <QrCodesSheet printView branches={branches} branch={branch} floorId={query.floor ?? null} tableId={query.table ?? null} canRotate={false} card={context.card} shop={context.shop} />;
}
