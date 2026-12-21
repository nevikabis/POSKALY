import { requirePermission } from "@/lib/access/page-guard";
import { RoleCompare } from "@/components/staff/role-compare";

interface PageProps {
  params: Promise<{ locale: string }>;
}

/** Staff → Roles → Compare (roles review 18): the roles side by side, printable and downloadable. */
export default async function RolesComparePage({ params }: PageProps) {
  const { locale } = await params;
  await requirePermission(locale, "staff.manage_roles");
  return <RoleCompare />;
}
