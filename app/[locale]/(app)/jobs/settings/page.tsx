import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { JobSettingsForm } from "@/components/jobs/job-settings-form";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Job settings (CG3 W3-T5, SV22): needs `jobs.manage`. */
export default async function JobSettingsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("jobs");
  await requirePermission(locale, "jobs.manage");
  return <JobSettingsForm />;
}
