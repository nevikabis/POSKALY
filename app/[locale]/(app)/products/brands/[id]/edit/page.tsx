import { notFound } from "next/navigation";
import { BrandForm } from "@/components/catalog/brand-form";
import { requirePermission } from "@/lib/access/page-guard";
import { brandEditPageData } from "@/lib/catalog/page-data";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

export default async function EditBrandPage({ params }: PageProps) {
  const { locale, id } = await params;
  await requirePermission(locale, "products.edit");

  const brand = await brandEditPageData(id);
  if (!brand) notFound();

  return <BrandForm brand={brand} />;
}
