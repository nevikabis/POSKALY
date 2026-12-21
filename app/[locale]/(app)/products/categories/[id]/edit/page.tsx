import { notFound } from "next/navigation";
import { CategoryForm } from "@/components/catalog/category-form";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { categoryEditPageData } from "@/lib/catalog/page-data";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

export default async function EditCategoryPage({ params }: PageProps) {
  const { locale, id } = await params;
  const session = await requirePermission(locale, "products.edit");

  const data = await categoryEditPageData(id);
  if (!data) notFound();

  return (
    <CategoryForm
      category={data.category}
      categories={data.categories}
      taxGroups={data.taxGroups}
      canSaveOptionTemplates={hasPermission(session.user.permissions, "products.create")}
      loyalty={data.loyalty}
      canSetLoyalty={hasPermission(session.user.permissions, "settings.loyalty")}
    />
  );
}
