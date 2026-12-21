import { requireFeature } from "@/lib/port-shims/page-feature";
import { notFound } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { JobRecord } from "@/components/jobs/job-record";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { isValidId as isRecordId } from "@/lib/ids";

interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** A job (CG3 W3-T5, SV16): read with `jobs.view`; each action its own key. */
export default async function JobRoute({ params }: PageProps) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  await requireFeature("jobs");
  const session = await requirePermission(locale, "jobs.view");
  if (!isRecordId(id)) notFound();
  const has = (key: string) => hasPermission(session.user.permissions, key);
  return <JobRecord id={id} gates={{ canUpdate: has("jobs.update"), canManage: has("jobs.manage"), canQuote: has("jobs.quote"), canComplete: has("jobs.complete"), canCreate: has("jobs.create") }} />;
}
