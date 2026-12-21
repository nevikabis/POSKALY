import { requirePermission } from "@/lib/access/page-guard";
import { InventorySettingsContent } from "./inventory-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.inventory");
  return <InventorySettingsContent />;
}
