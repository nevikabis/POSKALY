import { setRequestLocale } from "next-intl/server";
import { GoodsReceiptsTable } from "@/components/purchasing/goods-receipts-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { listGoodsReceipts } from "@/lib/purchasing/goods-receipts";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { GoodsReceiptListQuerySchema } from "@/lib/purchasing/purchasing-schemas";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Purchasing → Goods received, at the viewer's branches. */
export default async function GoodsReceiptsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = purchasingViewerOf(session.user);
  const [list, options] = await Promise.all([
    listGoodsReceipts(parsePageQuery(await searchParams, GoodsReceiptListQuerySchema), viewer),
    purchasingFormOptions(viewer),
  ]);
  return (
    <GoodsReceiptsTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      branches={options.branches}
      now={new Date().toISOString()}
      canReceive={hasPermission(session.user.permissions, "purchasing.receive")}
    />
  );
}
