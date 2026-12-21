import { setRequestLocale } from "next-intl/server";
import { PurchaseReturnsTable } from "@/components/purchasing/purchase-returns-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { parsePageQuery } from "@/lib/api/validate";
import { listPurchaseReturns } from "@/lib/purchasing/purchase-returns";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { PurchaseReturnListQuerySchema } from "@/lib/purchasing/purchasing-schemas";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Purchasing → Returns, at the viewer's branches. */
export default async function PurchaseReturnsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = purchasingViewerOf(session.user);
  const [list, options] = await Promise.all([
    listPurchaseReturns(parsePageQuery(await searchParams, PurchaseReturnListQuerySchema), viewer),
    purchasingFormOptions(viewer),
  ]);
  return (
    <PurchaseReturnsTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      branches={options.branches}
      now={new Date().toISOString()}
    />
  );
}
