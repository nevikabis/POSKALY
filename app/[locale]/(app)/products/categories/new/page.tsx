import { CategoryForm } from "@/components/catalog/category-form";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { categoriesPageData } from "@/lib/catalog/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export default async function NewCategoryPage({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "products.create");

  const { categories, taxGroups, loyalty } = await categoriesPageData();

  // products.create is also what saving an option for reuse asks.
  return (
    <CategoryForm
      categories={categories}
      taxGroups={taxGroups}
      canSaveOptionTemplates
      loyalty={loyalty}
      canSetLoyalty={hasPermission(session.user.permissions, "settings.loyalty")}
    />
  );
}
