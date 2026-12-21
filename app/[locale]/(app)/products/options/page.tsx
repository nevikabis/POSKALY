import { setRequestLocale } from "next-intl/server";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { optionTemplatesPageData } from "@/lib/catalog/page-data";
import { OptionTemplatesManager } from "@/components/catalog/options/option-templates-manager";
import type { OptionTemplate } from "@/components/catalog/options/types";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/**
 * Products → Options (option templates). Opens with `products.view`;
 * creating, editing (reorder, on/off) and deleting follow `products.create` /
 * `.edit` / `.delete`, which the API checks again.
 */
export default async function OptionTemplatesPage({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  const session = await requirePermission(locale, "products.view");
  const permissions = session.user.permissions;

  // Read here so the list paints with the page; null on a failed read, and
  // the screen loads it itself.
  const initialTemplates: OptionTemplate[] | null = await optionTemplatesPageData();

  return (
    <OptionTemplatesManager
      initialTemplates={initialTemplates}
      canCreate={hasPermission(permissions, "products.create")}
      canEdit={hasPermission(permissions, "products.edit")}
      canDelete={hasPermission(permissions, "products.delete")}
    />
  );
}
