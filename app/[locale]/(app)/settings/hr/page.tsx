import { HrSettingsContent } from "@/components/settings/sections/hr/hr-settings-content";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Settings → HR (docs/HRM_PLAN.md §4.15): the HR switch and its rules. */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "settings.hr");
  return <HrSettingsContent />;
}
