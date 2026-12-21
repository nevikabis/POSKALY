import { setRequestLocale } from "next-intl/server";
import { FixedAssetsView } from "@/components/accounting/fixed-assets";
import { requirePermission } from "@/lib/access/page-guard";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { fixedAssetFormOptions, listFixedAssets } from "@/lib/accounting/fixed-assets";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const STATUSES = ["all", "active", "disposed", "voided"] as const;

/** Accounting → Fixed assets: the list, with what is still held; "New asset" for whoever may post journals. */
export default async function FixedAssetsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "accounting.view");
  const viewer = accountingViewerOf(session.user);
  const wanted = (await searchParams).status;
  const status = STATUSES.find((value) => value === (Array.isArray(wanted) ? wanted[0] : wanted)) ?? "all";
  const list = await listFixedAssets({ status }, viewer);
  const options = list.canCreate ? await fixedAssetFormOptions(viewer) : null;
  return <FixedAssetsView list={list} status={status} options={options} />;
}
