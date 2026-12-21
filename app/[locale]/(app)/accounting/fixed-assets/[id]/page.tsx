import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { FixedAssetDetailView } from "@/components/accounting/fixed-asset-detail";
import { requirePermission } from "@/lib/access/page-guard";
import { NotFoundError } from "@/lib/api/errors";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { fixedAssetFormOptions, getFixedAsset } from "@/lib/accounting/fixed-assets";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One fixed asset: its schedule, its journals, and selling, scrapping or voiding it. */
export default async function FixedAssetPage({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  const asset = await getFixedAsset(id, viewer).catch((error: unknown) => {
    if (error instanceof NotFoundError) notFound();
    throw error;
  });
  const options = asset.can.dispose ? await fixedAssetFormOptions(viewer) : null;
  return <FixedAssetDetailView asset={asset} options={options} />;
}
