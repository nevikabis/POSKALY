import { requireFeaturePage } from "@/lib/business-type/page";
import { setRequestLocale } from "next-intl/server";
import { TagsPage } from "@/components/tags/tags-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** BT Wave 1 Lane S (D-778): Inventory → Tags (Settings → Inventory "Tags"; the plan feature `tags.codes`: PAGE_FEATURES). Reads with See stock or `inventory.tags`. */
export default async function Route({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("tags");
  const session = await requirePermission(locale, ["inventory.view", "inventory.tags"]);
  return <TagsPage canEdit={hasPermission(session.user.permissions, "inventory.tags")} />;
}
