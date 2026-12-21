import { requireFeature } from "@/lib/port-shims/page-feature";
import { setRequestLocale } from "next-intl/server";
import { JobsPage } from "@/components/jobs/jobs-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Jobs (CG3 W3-T5, SV14): the board and the table. `jobs.view` to see, `jobs.create` to take one in, `jobs.update` to move, `jobs.quote` to record an answer. */
export default async function JobsRoute({ params }: PageProps) {
  const { locale } = await params;
  setRequestLocale(locale);
  await requireFeature("jobs");
  const session = await requirePermission(locale, "jobs.view");
  const has = (key: string) => hasPermission(session.user.permissions, key);
  return <JobsPage canCreate={has("jobs.create")} canMove={has("jobs.update")} canQuote={has("jobs.quote")} />;
}
