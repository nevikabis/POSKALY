import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { JobForm } from "@/components/jobs/job-form";
import { requirePermission } from "@/lib/access/page-guard";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** New job (CG3 W3-T5, SV15): needs `jobs.create`. */
export default async function NewJobRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("jobs");
  await requirePermission(locale, "jobs.create");
  return <JobForm defaultBranchId={null} />;
}
