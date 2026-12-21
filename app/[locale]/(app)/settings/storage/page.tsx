import { requirePermission } from "@/lib/access/page-guard";
import { StorageContent } from "./storage-content";

export default async function StorageSettingsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  await requirePermission(locale, "settings.storage");
  return <StorageContent />;
}
