import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { NotificationsSettingsContent } from "./notifications-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "settings.notifications");
  // CRM P14: each customer notice links to its words in Marketing → Templates, for whoever may read them.
  return <NotificationsSettingsContent canOpenTemplates={hasPermission(session.user.permissions, "marketing.view")} />;
}
