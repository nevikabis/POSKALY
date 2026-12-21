import { setRequestLocale } from "next-intl/server";
import { ProjectStatementPage } from "@/components/hardware/projects-page";
import { requirePermission } from "@/lib/access/page-guard";
import { hasPermission } from "@/lib/access/permissions";
import { requireFeaturePage } from "@/lib/business-type/page";

interface PageProps {
  params: Promise<{ locale: string; handle: string; projectId: string }>;
}

/** BT Lane H Hardware (D-776): a project's statement. Reads with customers.view. */
export default async function Route({ params }: PageProps) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);
  await requireFeaturePage("project");
  const session = await requirePermission(locale, "customers.view");
  return <ProjectStatementPage projectId={projectId} canEdit={hasPermission(session.user.permissions, "customers.edit")} />;
}
