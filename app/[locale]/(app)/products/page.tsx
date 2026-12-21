import { setRequestLocale } from "next-intl/server";
import { hasFeature } from "@/lib/business-type";
import { ProductsDataTable } from "@/components/products/products-data-table";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { parsePageQuery } from "@/lib/api/validate";
import { productListPageData } from "@/lib/products/page-data";
import { ProductListQuerySchema, toProductListQuery } from "@/lib/products/product-list-query";

interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * The product list. The query string is parsed exactly as the API route and
 * the export parse it (lib/products/product-list-query.ts), so a pasted URL
 * shows what was on screen and exports the same rows.
 */
export default async function ProductsPage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "products.view");
  const permissions = session.user.permissions;
  const can = {
    create: hasPermission(permissions, "products.create"),
    edit: hasPermission(permissions, "products.edit"),
    delete: hasPermission(permissions, "products.delete"),
    import: hasPermission(permissions, "products.import"),
    viewCost: hasPermission(permissions, "products.view_cost"),
    // CRM 2 P37: the search finds a unit by its serial (IMEI) too.
    serials: hasPermission(permissions, "inventory.view"),
  };
  const now = new Date();
  const query = toProductListQuery(parsePageQuery(await searchParams, ProductListQuerySchema), now);
  const { list, categories, brands } = await productListPageData(query, {
    canViewCost: can.viewCost,
    // G4: someone limited to some branches reads their stock, not every branch's.
    locationIds: scopeOf({
      isOwner: session.user.isOwner === true,
      locationIds: session.user.locationIds ?? [],
      registerIds: session.user.registerIds ?? [],
    }).locationIds,
  });

  return (
    <ProductsDataTable
      locale={locale}
      data={list.items}
      pagination={{ page: list.page, limit: list.limit, total: list.total, totalPages: list.totalPages }}
      categories={categories.map((category) => ({ _id: category._id, path: category.path }))}
      brands={brands}
      can={can}
      now={now.toISOString()}
      medicines={await hasFeature("pharmacy.medicines")}
      devices={await hasFeature("electronics.devices")}
      parts={await hasFeature("autoparts.vehicles")}
    />
  );
}
