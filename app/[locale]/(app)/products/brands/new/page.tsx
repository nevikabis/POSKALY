import { BrandForm } from "@/components/catalog/brand-form";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export default async function NewBrandPage({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "products.create");

  return <BrandForm />;
}
