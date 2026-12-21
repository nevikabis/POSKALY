import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { QrCodesSheet } from "@/components/restaurant/qr/qr-codes-sheet";
import { requirePermission } from "@/lib/access/page-guard";
import { mayRotateQr, qrCardContext } from "@/lib/restaurant/qr-card";
import { restaurantBranches } from "@/lib/restaurant/restaurant-page";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ branch?: string | string[]; floor?: string; table?: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "restaurant.qr.codes" });
  return { title: t("title"), robots: { index: false, follow: false } };
}

/**
 * rst-t6 (posmic restaurant/qr-codes): Restaurant → QR codes, a branch's tables' QR cards to print (one floor or one table
 * by the address), and a table's code replaced. The restaurant being switched on is the layout's question.
 */
export default async function QrCodesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "restaurant.manage");
  const query = await searchParams;
  const [{ branches, branch }, context] = await Promise.all([restaurantBranches(session.user, query.branch), qrCardContext()]);
  return (
    <QrCodesSheet
      key={branch?.id ?? "none"}
      branches={branches}
      branch={branch}
      floorId={query.floor ?? null}
      tableId={query.table ?? null}
      canRotate={mayRotateQr(session.user.permissions)}
      card={context.card}
      shop={context.shop}
    />
  );
}
