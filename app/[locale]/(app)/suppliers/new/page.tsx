import { requirePermission } from "@/lib/access/page-guard";
import { SupplierForm } from "@/components/suppliers/supplier-form";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Suppliers → Add supplier. */
export default async function NewSupplierPage({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "suppliers.create");
  return <SupplierForm supplier={null} />;
}
