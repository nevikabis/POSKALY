import { requirePermission } from "@/lib/access/page-guard";
import { scopeOf } from "@/lib/access/scope";
import { decideBranchAdministration } from "@/lib/locations/location-rules";
import { BranchesContent } from "@/components/settings/sections/branches/branches-content";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Settings → Branches. Adding, deleting and moving the default is for an account at every branch. */
export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "settings.branches");
  return <BranchesContent canAdminister={decideBranchAdministration(scopeOf(session.user)).allowed} />;
}
