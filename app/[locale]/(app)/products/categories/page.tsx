import { CategoriesDataTable } from "@/components/catalog/categories-data-table";
import { CATEGORY_DEFAULT_SORT, CATEGORY_SORT_FIELDS, type CategorySort } from "@/components/catalog/list-defaults";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { categoriesPageData } from "@/lib/catalog/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

function param(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Products → Categories: the whole tree in one table, indented by level.
 * Every category is read (a few hundred at most) and the table filters in
 * the browser, so a matching sub-category keeps its parents on screen.
 */
export default async function CategoriesPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "products.view");
  const search = await searchParams;

  const permissions = session.user.permissions;
  const canCreate = hasPermission(permissions, "products.create");
  const canEdit = hasPermission(permissions, "products.edit");
  const canDelete = hasPermission(permissions, "products.delete");
  const canImport = hasPermission(permissions, "products.import");

  const { categories, taxGroups } = await categoriesPageData();

  const page = Math.max(1, Number.parseInt(param(search.page) ?? "1", 10) || 1);
  const searchQuery = param(search.search) ?? "";
  const status = param(search.status) === "active" || param(search.status) === "inactive" ? param(search.status)! : "all";
  const requestedSort = param(search.sortBy);
  const sortBy: CategorySort = (CATEGORY_SORT_FIELDS as readonly string[]).includes(requestedSort ?? "")
    ? (requestedSort as CategorySort)
    : CATEGORY_DEFAULT_SORT;
  const sortOrder = param(search.sortOrder) === "desc" ? "desc" : "asc";

  return (
    <CategoriesDataTable
      categories={categories}
      taxGroups={taxGroups}
      canCreate={canCreate}
      canEdit={canEdit}
      canDelete={canDelete}
      canImport={canImport}
      initialPage={page}
      initialSearch={searchQuery}
      initialStatus={status}
      initialSortBy={sortBy}
      initialSortOrder={sortOrder}
    />
  );
}
