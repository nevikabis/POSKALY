import { requirePermission } from "@/lib/access/page-guard";
import { MaintenanceSettingsContent } from "./maintenance-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.maintenance");
  return <MaintenanceSettingsContent />;
}
