import { Suspense } from "react";
import { AdminListSkeleton } from "@/components/common/admin-list-skeleton";
import { BrandsDataTable } from "@/components/catalog/brands-data-table";
import { BRAND_DEFAULT_SORT, BRAND_PAGE_SIZE } from "@/components/catalog/list-defaults";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { BRAND_SORT_FIELDS } from "@/lib/catalog/brands";
import { brandListPageData, brandStatsPageData } from "@/lib/catalog/page-data";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

type SearchParams = { [key: string]: string | string[] | undefined };

function param(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Products → Brands: paged on the server, the URL holds the query. A reference list: its counts are the status tabs' badges, not a stat strip (B5). */
export default async function BrandsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "products.view");
  const search = await searchParams;

  const permissions = session.user.permissions;

  return (
    <Suspense fallback={<AdminListSkeleton stats={0} columns={3} tabs={3} toolbarAction={false} />}>
      <BrandsTable
        searchParams={search}
        canCreate={hasPermission(permissions, "products.create")}
        canEdit={hasPermission(permissions, "products.edit")}
        canDelete={hasPermission(permissions, "products.delete")}
        canImport={hasPermission(permissions, "products.import")}
      />
    </Suspense>
  );
}

async function BrandsTable({
  searchParams,
  canCreate,
  canEdit,
  canDelete,
  canImport,
}: {
  searchParams: SearchParams;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canImport: boolean;
}) {
  const status = param(searchParams.status);
  const sortBy = param(searchParams.sortBy);
  const [list, counts] = await Promise.all([
    brandListPageData({
      page: Math.max(1, Number.parseInt(param(searchParams.page) ?? "1", 10) || 1),
      limit: Math.min(100, Math.max(1, Number.parseInt(param(searchParams.limit) ?? "", 10) || BRAND_PAGE_SIZE)),
      search: param(searchParams.search)?.slice(0, 100) || null,
      status: status === "active" || status === "inactive" ? status : null,
      sortBy: sortBy && (BRAND_SORT_FIELDS as readonly string[]).includes(sortBy) ? sortBy : BRAND_DEFAULT_SORT,
      sortOrder: param(searchParams.sortOrder) === "desc" ? "desc" : "asc",
    }),
    brandStatsPageData(),
  ]);

  return (
    <BrandsDataTable
      data={list.items}
      pagination={{
        page: list.page,
        limit: list.limit,
        total: list.total,
        totalPages: list.totalPages,
      }}
      canCreate={canCreate}
      canEdit={canEdit}
      canDelete={canDelete}
      canImport={canImport}
      counts={counts}
    />
  );
}
