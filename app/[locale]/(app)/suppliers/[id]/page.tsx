import { requirePermission } from "@/lib/access/page-guard";
import { SupplierDetailView } from "@/components/suppliers/supplier-detail";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** One supplier: details, notes, and the tabs purchasing and accounting add. */
export default async function SupplierPage({ params }: PageProps) {
  const { locale, id } = await params;
  const session = await requirePermission(locale, "suppliers.view");
  return <SupplierDetailView supplierId={id} permissions={session.user.permissions} />;
}
