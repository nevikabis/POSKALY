import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { JobsReportPage } from "@/components/jobs/jobs-report";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Jobs report (CG3 W3-T5, SV23): needs `jobs.manage`. */
export default async function JobsReportRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("jobs");
  await requirePermission(locale, "jobs.manage");
  return <JobsReportPage />;
}
