import { setRequestLocale } from "next-intl/server";
import { SupplierPaymentsTable } from "@/components/purchasing/supplier-payments-table";
import { requirePermission } from "@/lib/access/page-guard";
import { openAtWorkingBranch } from "@/lib/access/working-branch";
import { hasPermission } from "@/lib/access/permissions";
import { parsePageQuery } from "@/lib/api/validate";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { purchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import { SupplierPaymentListQuerySchema } from "@/lib/purchasing/purchasing-schemas";
import { listSupplierPayments } from "@/lib/purchasing/supplier-payments";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** Purchasing → Payments, from the viewer's branches. */
export default async function SupplierPaymentsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "purchasing.view");
  // G7: opened without a branch, the list opens at the working branch.
  await openAtWorkingBranch(await searchParams, session.user);
  const viewer = purchasingViewerOf(session.user);
  const [list, options] = await Promise.all([
    listSupplierPayments(parsePageQuery(await searchParams, SupplierPaymentListQuerySchema), viewer),
    purchasingFormOptions(viewer),
  ]);
  return (
    <SupplierPaymentsTable
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      branches={options.branches}
      now={new Date().toISOString()}
      canPay={hasPermission(session.user.permissions, "purchasing.pay")}
    />
  );
}
